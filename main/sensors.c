#include "sensors.h"
#include "app_config.h"
#include "app_state.h"
#include "onewire.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "sensors";
static const uint8_t ROM_BOILER[8] = {0x28,0xBB,0x0F,0x79,0x97,0x03,0x03,0x50};
static const uint8_t ROM_RETURN[8] = {0x28,0xFF,0x64,0x1F,0x54,0x6F,0x92,0xEE};
static const uint8_t ROM_OUTGOING[8] = {0x28,0xFF,0x64,0x1F,0x54,0x6D,0xE4,0x5A};

static bool read_with_retry(const uint8_t rom[8],float *temperature) {
    for (int attempt=0;attempt<3;attempt++) {
        if(onewire_read_temperature(rom,temperature))return true;
        vTaskDelay(pdMS_TO_TICKS(5));
    }
    return false;
}

static void sensors_task(void *arg) {
    onewire_init();
    while (true) {
        bool started = onewire_start_conversion();
        vTaskDelay(pdMS_TO_TICKS(800));
        float boiler, outgoing, returning;
        bool ok = started && read_with_retry(ROM_BOILER, &boiler)
             && read_with_retry(ROM_OUTGOING, &outgoing)
             && read_with_retry(ROM_RETURN, &returning);

        xSemaphoreTake(app_state_mutex(), portMAX_DELAY);
        boiler_state_t *s = app_state_unsafe();
        if (ok) {
            s->boiler = boiler; s->outgoing = outgoing; s->returning = returning;
            s->temperatures_valid = true; s->temperatures_at_us = esp_timer_get_time();
        } else {
            if(!s->temperatures_at_us||esp_timer_get_time()-s->temperatures_at_us>TEMPERATURE_TTL_US)
                s->temperatures_valid=false;
            s->sensor_errors++;
            ESP_LOGW(TAG, "DS18B20 read failed (%lu)", (unsigned long)s->sensor_errors);
        }
        xSemaphoreGive(app_state_mutex());
        vTaskDelay(pdMS_TO_TICKS(SENSOR_PERIOD_MS - 800));
    }
}

void sensors_start(void) { xTaskCreate(sensors_task, "sensors", 4096, NULL, 5, NULL); }
