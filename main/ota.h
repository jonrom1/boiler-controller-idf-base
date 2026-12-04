#pragma once
#include <stdbool.h>
#include <stddef.h>
void ota_start(void);
bool ota_request(const char *url, const char *sha256, size_t content_length);
bool ota_update_begin(void);
void ota_update_end(void);
