#pragma once

#include "sdkconfig.h"

#define BOILER_FW_VERSION "boiler-iot-idf v0.14-normal-control"
#define BOILER_BUILD_ID "firmware-hmi-parity-20261205"

#define PIN_ONEWIRE 4
#define PIN_RELAY 16
#define PIN_STEPPER_DIR 26
#define PIN_STEPPER_STEP 27
#define PIN_STEPPER_ENABLE 25
#define PIN_LIMIT_SWITCH 33

#define STEPPER_CLOSED_POSITION 0
#define STEPPER_OPEN_POSITION (-620)
#define STEPPER_CALIBRATION_MAX_STEPS 700
#define STEPPER_CALIBRATION_STEP_PERIOD_MS 200
#define STEPPER_LIMIT_TIGHTEN_STEPS 20
#define STEPPER_MOVE_TIMEOUT_MS 150000
#define STEPPER_BACKOFF_POSITION (-30)
#define SENSOR_PERIOD_MS 2000
#define CONTROL_PERIOD_MS 500
#define MQTT_STATE_PERIOD_MS 5000
#define WEATHER_TTL_US (30LL * 60 * 1000000)
#define CONTROL_INPUT_TTL_US (2LL * 60 * 1000000)
#define TEMPERATURE_TTL_US (10LL * 1000000)
#define ELECTRIC_BOILER_LOW_MARGIN_C 5.0f
#define ELECTRIC_BOILER_HIGH_MARGIN_C 10.0f
#define ELECTRIC_MIN_ON_US (180LL * 1000000)
#define ELECTRIC_MIN_OFF_US (180LL * 1000000)
#define SETPOINT_MIN_C 15.0f
#define SETPOINT_MAX_C 40.0f

// Existing boiler-now hardware drives the local oil relay HIGH=on, LOW=off.
#define RELAY_ON_LEVEL 1
#define RELAY_OFF_LEVEL 0

#define CONTROL_VALID_SPOT (1u << 0)
#define CONTROL_VALID_TRANSFER (1u << 1)
#define CONTROL_VALID_OIL (1u << 2)
#define CONTROL_VALID_PERIOD (1u << 3)

/* Optional read-only upstreams for the dashboard's external cards. Keep these
 * empty unless the corresponding service is reachable from the controller's
 * network. They are intentionally not populated with private addresses. */
#ifndef CONFIG_BOILER_HAN_STATUS_URL
#define CONFIG_BOILER_HAN_STATUS_URL ""
#endif
#ifndef CONFIG_BOILER_OIL_STATUS_URL
#define CONFIG_BOILER_OIL_STATUS_URL ""
#endif
#ifndef CONFIG_BOILER_OIL_HISTORY_URL
#define CONFIG_BOILER_OIL_HISTORY_URL ""
#endif
#ifndef CONFIG_BOILER_PRICE_HISTORY_URL
#define CONFIG_BOILER_PRICE_HISTORY_URL ""
#endif
