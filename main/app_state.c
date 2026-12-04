#include "app_state.h"
#include <math.h>
#include <string.h>
#include "nvs.h"

static boiler_state_t state;
static SemaphoreHandle_t mutex;

void app_state_init(void) {
    mutex = xSemaphoreCreateMutex();
    memset(&state, 0, sizeof(state));
    state.boiler = state.outgoing = state.returning = NAN;
    state.outdoor = state.forecast = state.spot_price = state.transfer_price = state.oil_price = NAN;
    state.manual_offset = 0.0f;
    state.setpoint = state.setpoint_target = 25.0f;
    state.stepper_control_enabled = true;
    state.stepper_speed_limit = 5.0f;
    nvs_handle_t nvs;
    if(nvs_open("boiler",NVS_READONLY,&nvs)==ESP_OK){
        size_t size=sizeof(state.manual_offset);
        nvs_get_blob(nvs,"offset",&state.manual_offset,&size);
        nvs_close(nvs);
        if(!isfinite(state.manual_offset)||state.manual_offset<-10||state.manual_offset>10)state.manual_offset=0;
    }
}

void app_state_get(boiler_state_t *out) {
    xSemaphoreTake(mutex, portMAX_DELAY);
    *out = state;
    xSemaphoreGive(mutex);
}

void app_state_set(const boiler_state_t *value) {
    xSemaphoreTake(mutex, portMAX_DELAY);
    state = *value;
    xSemaphoreGive(mutex);
}

SemaphoreHandle_t app_state_mutex(void) { return mutex; }
boiler_state_t *app_state_unsafe(void) { return &state; }
