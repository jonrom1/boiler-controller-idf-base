#include "stepper.h"
#include "app_config.h"
#include "app_state.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "nvs.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include <math.h>
#include <time.h>

static const char *TAG = "stepper";
typedef enum { CMD_CALIBRATE, CMD_CALIBRATE_AUTO, CMD_FALLBACK, CMD_ENABLE, CMD_DISABLE, CMD_RESET } stepper_command_t;
static QueueHandle_t command_queue;

static bool limit_active(void) { return gpio_get_level(PIN_LIMIT_SWITCH) == 0; }
static void driver_enable(bool on) { gpio_set_level(PIN_STEPPER_ENABLE, on ? 0 : 1); }
static void pulse_step(int direction) {
    gpio_set_level(PIN_STEPPER_DIR, direction > 0 ? 1 : 0);
    gpio_set_level(PIN_STEPPER_STEP, 1); esp_rom_delay_us(5);
    gpio_set_level(PIN_STEPPER_STEP, 0);
}

static void update_status(bool calibrated, bool fault, bool moving, bool control_enabled,
                          control_mode_t mode, int32_t position) {
    xSemaphoreTake(app_state_mutex(), portMAX_DELAY);
    boiler_state_t *s = app_state_unsafe();
    s->stepper_calibrated = calibrated; s->stepper_fault = fault;
    s->stepper_moving = moving; s->stepper_control_enabled = control_enabled;
    s->control_mode = mode; s->stepper_position = position;
    s->limit_active = limit_active();
    xSemaphoreGive(app_state_mutex());
}

static bool seek_closed_limit(int32_t *position) {
    uint32_t steps = 0;
    driver_enable(true);
    while (!limit_active() && steps < STEPPER_CALIBRATION_MAX_STEPS) {
        pulse_step(+1);
        steps++;
        vTaskDelay(pdMS_TO_TICKS(STEPPER_CALIBRATION_STEP_PERIOD_MS));
    }
    if (!limit_active()) {
        driver_enable(false);
        ESP_LOGE(TAG,"closed limit not found after %lu steps",(unsigned long)steps);
        return false;
    }
    ESP_LOGI(TAG,"closed limit found after %lu steps",(unsigned long)steps);
    for (uint32_t tighten=0;tighten<STEPPER_LIMIT_TIGHTEN_STEPS;tighten++) {
        pulse_step(+1);
        vTaskDelay(pdMS_TO_TICKS(STEPPER_CALIBRATION_STEP_PERIOD_MS));
    }
    driver_enable(false);
    *position = STEPPER_CLOSED_POSITION;
    return true;
}

static bool move_to(int32_t *position, int32_t target, uint32_t timeout_ms) {
    int64_t end = esp_timer_get_time() + timeout_ms * 1000LL;
    driver_enable(true);
    while (*position != target && esp_timer_get_time() < end) {
        int direction = target > *position ? +1 : -1;
        if (direction > 0 && limit_active()) { *position = STEPPER_CLOSED_POSITION; break; }
        if (direction < 0 && *position <= STEPPER_OPEN_POSITION) break;
        pulse_step(direction); *position += direction; vTaskDelay(pdMS_TO_TICKS(200));
    }
    driver_enable(false);
    return *position == target;
}

static bool run_calibration(int32_t *position, bool backoff) {
    ESP_LOGI(TAG, "%s toward closed limit", backoff ? "fallback" : "calibration");
    if (!seek_closed_limit(position)) return false;
    return !backoff || move_to(position, STEPPER_BACKOFF_POSITION, STEPPER_MOVE_TIMEOUT_MS);
}

static bool enqueue(stepper_command_t command) {
    return command_queue && xQueueSend(command_queue, &command, 0) == pdTRUE;
}

static void stepper_task(void *arg) {
    gpio_config_t out = {.pin_bit_mask=(1ULL<<PIN_STEPPER_DIR)|(1ULL<<PIN_STEPPER_STEP)|(1ULL<<PIN_STEPPER_ENABLE), .mode=GPIO_MODE_OUTPUT};
    gpio_config(&out);
    gpio_config_t in = {.pin_bit_mask=1ULL<<PIN_LIMIT_SWITCH, .mode=GPIO_MODE_INPUT, .pull_up_en=GPIO_PULLUP_ENABLE};
    gpio_config(&in); driver_enable(false);

    int32_t position = 0; bool control_enabled = true;
    bool calibrated = run_calibration(&position, false);
    update_status(calibrated, !calibrated, false, control_enabled, CONTROL_NORMAL, position);
    if (!calibrated) ESP_LOGE(TAG, "startup calibration failed; movement inhibited");

    while (true) {
        stepper_command_t command;
        if (xQueueReceive(command_queue, &command, 0) == pdTRUE) {
            if (command == CMD_ENABLE) control_enabled = true;
            else if (command == CMD_DISABLE) control_enabled = false;
            else if (command == CMD_RESET) { position = STEPPER_CLOSED_POSITION; calibrated = limit_active(); }
            else {
                bool automatic = command == CMD_CALIBRATE_AUTO;
                control_mode_t mode = command == CMD_FALLBACK ? CONTROL_FALLBACK : CONTROL_CALIBRATION;
                update_status(calibrated, false, true, control_enabled, mode, position);
                calibrated = run_calibration(&position, command == CMD_FALLBACK);
                if (calibrated && command != CMD_FALLBACK) {
                    time_t now = time(NULL);
                    xSemaphoreTake(app_state_mutex(), portMAX_DELAY);
                    app_state_unsafe()->last_calibration_epoch = now;
                    app_state_unsafe()->last_calibration_automatic = automatic;
                    xSemaphoreGive(app_state_mutex());
                    nvs_handle_t nvs;
                    if (nvs_open("boiler", NVS_READWRITE, &nvs) == ESP_OK) {
                        nvs_set_blob(nvs, "cal_epoch", &now, sizeof(now));
                        nvs_commit(nvs);
                        nvs_close(nvs);
                    }
                }
            }
            update_status(calibrated, !calibrated, false, control_enabled, CONTROL_NORMAL, position);
        }

        float speed;
        xSemaphoreTake(app_state_mutex(), portMAX_DELAY);
        speed = app_state_unsafe()->stepper_speed;
        app_state_unsafe()->limit_active = limit_active();
        xSemaphoreGive(app_state_mutex());
        int direction = speed > 0 ? +1 : speed < 0 ? -1 : 0;
        if (!calibrated || !control_enabled) direction = 0;
        if (direction > 0 && (limit_active() || position >= STEPPER_CLOSED_POSITION)) {
            position = STEPPER_CLOSED_POSITION;
            direction = 0;
        }
        if (direction < 0 && position <= STEPPER_OPEN_POSITION) direction = 0;
        driver_enable(direction != 0);
        if (direction) { pulse_step(direction); position += direction; }
        update_status(calibrated, !calibrated, direction != 0, control_enabled, CONTROL_NORMAL, position);
        uint32_t delay_ms = direction ? (uint32_t)(1000.0f/fabsf(speed)) : 20;
        if (delay_ms < 10) delay_ms = 10;
        vTaskDelay(pdMS_TO_TICKS(delay_ms));
    }
}

void stepper_start(void) {
    command_queue = xQueueCreate(8, sizeof(stepper_command_t));
    xTaskCreate(stepper_task, "stepper", 4096, NULL, 6, NULL);
}
bool stepper_request_calibration(void) { return enqueue(CMD_CALIBRATE); }
bool stepper_request_automatic_calibration(void) { return enqueue(CMD_CALIBRATE_AUTO); }
bool stepper_request_fallback(void) { return enqueue(CMD_FALLBACK); }
bool stepper_set_control_enabled(bool enabled) { return enqueue(enabled ? CMD_ENABLE : CMD_DISABLE); }
bool stepper_request_position_reset(void) { return enqueue(CMD_RESET); }
