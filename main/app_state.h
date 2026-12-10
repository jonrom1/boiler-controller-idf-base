#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <time.h>
#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

typedef enum {
    HEATING_UNKNOWN = 0,
    HEATING_ELECTRIC,
    HEATING_OIL
} heating_mode_t;

typedef enum {
    CONTROL_NORMAL = 0,
    CONTROL_FALLBACK,
    CONTROL_CALIBRATION
} control_mode_t;

typedef enum {
    HEAT_OVERRIDE_AUTO = 0,
    HEAT_OVERRIDE_OFF,
    HEAT_OVERRIDE_ON
} heat_override_t;

typedef struct {
    float boiler;
    float outgoing;
    float returning;
    bool temperatures_valid;
    int64_t temperatures_at_us;

    float outdoor;
    bool outdoor_valid;
    int64_t outdoor_at_us;
    float forecast;
    bool forecast_valid;
    float spot_price;
    float transfer_price;
    float oil_price;
    uint8_t control_valid_mask;
    uint8_t transfer_period;
    int64_t control_inputs_at_us;

    float manual_offset;
    float auto_offset;
    float offset;
    float base_curve_factor;
    float setpoint;
    float setpoint_target;
    float outgoing_slope;
    bool boost_active;
    int64_t boost_until_us;
    heating_mode_t heating_mode;
    bool oil_enable;
    bool electric_enable;
    heat_override_t oil_override;
    heat_override_t electric_override;
    bool automation_override;
    float oil_start_c;
    float oil_stop_c;
    float electric_start_margin_c;
    float electric_stop_margin_c;
    time_t last_calibration_epoch;
    bool last_calibration_automatic;

    int32_t stepper_position;
    int32_t stepper_target;
    float stepper_speed;
    float stepper_speed_limit;
    bool stepper_moving;
    bool stepper_calibrated;
    bool stepper_control_enabled;
    bool stepper_fault;
    bool limit_active;
    control_mode_t control_mode;
    bool relay_manual_command;

    bool wifi_connected;
    bool mqtt_connected;
    uint32_t sensor_errors;
    uint32_t mqtt_reconnects;
} boiler_state_t;

typedef struct {
    float oil_start_c;
    float oil_stop_c;
    float electric_start_margin_c;
    float electric_stop_margin_c;
} boiler_heat_limits_t;

void app_state_init(void);
void app_state_get(boiler_state_t *out);
void app_state_set(const boiler_state_t *value);
SemaphoreHandle_t app_state_mutex(void);
boiler_state_t *app_state_unsafe(void);
void app_state_get_heat_limits(boiler_heat_limits_t *out);
bool app_state_validate_heat_limits(const boiler_heat_limits_t *limits);
esp_err_t app_state_commit_heat_limits(const boiler_heat_limits_t *limits);
