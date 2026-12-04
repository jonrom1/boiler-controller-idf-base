#pragma once

#include <stdbool.h>
#include <stdint.h>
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

void app_state_init(void);
void app_state_get(boiler_state_t *out);
void app_state_set(const boiler_state_t *value);
SemaphoreHandle_t app_state_mutex(void);
boiler_state_t *app_state_unsafe(void);
