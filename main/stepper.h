#pragma once
#include <stdbool.h>

void stepper_start(void);
bool stepper_request_calibration(void);
bool stepper_request_automatic_calibration(void);
bool stepper_request_fallback(void);
bool stepper_set_control_enabled(bool enabled);
bool stepper_request_position_reset(void);
