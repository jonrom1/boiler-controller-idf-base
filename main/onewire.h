#pragma once
#include <stdbool.h>
#include <stdint.h>

void onewire_init(void);
bool onewire_start_conversion(void);
bool onewire_read_temperature(const uint8_t rom[8], float *temperature);

