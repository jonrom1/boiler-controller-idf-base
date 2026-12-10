#include "app_state.h"
#include <math.h>
#include <string.h>
#include "nvs.h"
#include "app_config.h"

static boiler_state_t state;
static SemaphoreHandle_t mutex;

void app_state_init(void) {
    mutex = xSemaphoreCreateMutex();
    memset(&state, 0, sizeof(state));
    state.boiler = state.outgoing = state.returning = NAN;
    state.outdoor = state.forecast = state.spot_price = state.transfer_price = state.oil_price = NAN;
    state.manual_offset = 0.0f;
    state.base_curve_factor = 0.4f;
    state.oil_start_c = 40.0f;
    state.oil_stop_c = 75.0f;
    state.electric_start_margin_c = ELECTRIC_BOILER_LOW_MARGIN_C;
    state.electric_stop_margin_c = ELECTRIC_BOILER_HIGH_MARGIN_C;
    state.setpoint = state.setpoint_target = 25.0f;
    state.stepper_control_enabled = true;
    state.stepper_speed_limit = 5.0f;
    nvs_handle_t nvs;
    if(nvs_open("boiler",NVS_READONLY,&nvs)==ESP_OK){
        size_t size=sizeof(state.manual_offset);
        nvs_get_blob(nvs,"offset",&state.manual_offset,&size);
        size=sizeof(state.base_curve_factor);
        nvs_get_blob(nvs,"curve_factor",&state.base_curve_factor,&size);
        size=sizeof(state.oil_start_c); nvs_get_blob(nvs,"oil_start",&state.oil_start_c,&size);
        size=sizeof(state.oil_stop_c); nvs_get_blob(nvs,"oil_stop",&state.oil_stop_c,&size);
        size=sizeof(state.electric_start_margin_c); nvs_get_blob(nvs,"elec_start",&state.electric_start_margin_c,&size);
        size=sizeof(state.electric_stop_margin_c); nvs_get_blob(nvs,"elec_stop",&state.electric_stop_margin_c,&size);
        size=sizeof(state.last_calibration_epoch); nvs_get_blob(nvs,"cal_epoch",&state.last_calibration_epoch,&size);
        nvs_close(nvs);
        if(!isfinite(state.manual_offset)||state.manual_offset<-10||state.manual_offset>10)state.manual_offset=0;
        if(!isfinite(state.base_curve_factor)||state.base_curve_factor<0.4f||state.base_curve_factor>1.0f)state.base_curve_factor=0.4f;
        if(!isfinite(state.oil_start_c)||state.oil_start_c<20||state.oil_start_c>70)state.oil_start_c=40;
        if(!isfinite(state.oil_stop_c)||state.oil_stop_c<=state.oil_start_c||state.oil_stop_c>90)state.oil_stop_c=75;
        if(!isfinite(state.electric_start_margin_c)||state.electric_start_margin_c<1||state.electric_start_margin_c>15)state.electric_start_margin_c=5;
        if(!isfinite(state.electric_stop_margin_c)||state.electric_stop_margin_c<=state.electric_start_margin_c||state.electric_stop_margin_c>20)state.electric_stop_margin_c=10;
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

void app_state_get_heat_limits(boiler_heat_limits_t *out) {
    if (!out) return;
    xSemaphoreTake(mutex, portMAX_DELAY);
    out->oil_start_c = state.oil_start_c;
    out->oil_stop_c = state.oil_stop_c;
    out->electric_start_margin_c = state.electric_start_margin_c;
    out->electric_stop_margin_c = state.electric_stop_margin_c;
    xSemaphoreGive(mutex);
}

bool app_state_validate_heat_limits(const boiler_heat_limits_t *limits) {
    if (!limits) return false;
    return isfinite(limits->oil_start_c) && limits->oil_start_c >= 20.0f && limits->oil_start_c <= 70.0f &&
           isfinite(limits->oil_stop_c) && limits->oil_stop_c > limits->oil_start_c && limits->oil_stop_c <= 90.0f &&
           isfinite(limits->electric_start_margin_c) && limits->electric_start_margin_c >= 1.0f && limits->electric_start_margin_c <= 15.0f &&
           isfinite(limits->electric_stop_margin_c) && limits->electric_stop_margin_c > limits->electric_start_margin_c && limits->electric_stop_margin_c <= 20.0f;
}

esp_err_t app_state_commit_heat_limits(const boiler_heat_limits_t *limits) {
    if (!app_state_validate_heat_limits(limits)) return ESP_ERR_INVALID_ARG;

    nvs_handle_t nvs;
    esp_err_t err = nvs_open("boiler", NVS_READWRITE, &nvs);
    if (err != ESP_OK) return err;
    err = nvs_set_blob(nvs, "oil_start", &limits->oil_start_c, sizeof(limits->oil_start_c));
    if (err == ESP_OK) err = nvs_set_blob(nvs, "oil_stop", &limits->oil_stop_c, sizeof(limits->oil_stop_c));
    if (err == ESP_OK) err = nvs_set_blob(nvs, "elec_start", &limits->electric_start_margin_c, sizeof(limits->electric_start_margin_c));
    if (err == ESP_OK) err = nvs_set_blob(nvs, "elec_stop", &limits->electric_stop_margin_c, sizeof(limits->electric_stop_margin_c));
    if (err == ESP_OK) err = nvs_commit(nvs);
    nvs_close(nvs);
    if (err != ESP_OK) return err;

    xSemaphoreTake(mutex, portMAX_DELAY);
    state.oil_start_c = limits->oil_start_c;
    state.oil_stop_c = limits->oil_stop_c;
    state.electric_start_margin_c = limits->electric_start_margin_c;
    state.electric_stop_margin_c = limits->electric_stop_margin_c;
    xSemaphoreGive(mutex);
    return ESP_OK;
}

SemaphoreHandle_t app_state_mutex(void) { return mutex; }
boiler_state_t *app_state_unsafe(void) { return &state; }
