#include "onewire.h"
#include "app_config.h"
#include "driver/gpio.h"
#include "esp_rom_sys.h"
#include "freertos/FreeRTOS.h"

static portMUX_TYPE bus_mux = portMUX_INITIALIZER_UNLOCKED;

static inline void drive_low(void) { gpio_set_direction(PIN_ONEWIRE, GPIO_MODE_OUTPUT_OD); gpio_set_level(PIN_ONEWIRE, 0); }
static inline void release_bus(void) { gpio_set_direction(PIN_ONEWIRE, GPIO_MODE_INPUT); }
static inline int sample_bus(void) { return gpio_get_level(PIN_ONEWIRE); }

static bool reset_bus(void) {
    drive_low(); esp_rom_delay_us(480); release_bus(); esp_rom_delay_us(70);
    bool present = sample_bus() == 0;
    esp_rom_delay_us(410);
    return present;
}

static void write_bit(int bit) {
    drive_low();
    if (bit) { esp_rom_delay_us(6); release_bus(); esp_rom_delay_us(64); }
    else { esp_rom_delay_us(60); release_bus(); esp_rom_delay_us(10); }
}

static int read_bit(void) {
    drive_low(); esp_rom_delay_us(3); release_bus(); esp_rom_delay_us(10);
    int bit = sample_bus(); esp_rom_delay_us(53); return bit;
}

static void write_byte(uint8_t value) { for (int i = 0; i < 8; ++i) write_bit((value >> i) & 1); }
static uint8_t read_byte(void) { uint8_t v = 0; for (int i = 0; i < 8; ++i) v |= read_bit() << i; return v; }

static uint8_t crc8(const uint8_t *data, size_t len) {
    uint8_t crc = 0;
    while (len--) {
        uint8_t in = *data++;
        for (int i = 0; i < 8; ++i) {
            uint8_t mix = (crc ^ in) & 1;
            crc >>= 1;
            if (mix) crc ^= 0x8c;
            in >>= 1;
        }
    }
    return crc;
}

void onewire_init(void) { gpio_set_pull_mode(PIN_ONEWIRE, GPIO_PULLUP_ONLY); release_bus(); }

bool onewire_start_conversion(void) {
    taskENTER_CRITICAL(&bus_mux);
    bool present=reset_bus();
    if (present) { write_byte(0xcc); write_byte(0x44); }
    taskEXIT_CRITICAL(&bus_mux);
    return present;
}

bool onewire_read_temperature(const uint8_t rom[8], float *temperature) {
    uint8_t scratch[9];
    taskENTER_CRITICAL(&bus_mux);
    bool present=reset_bus();
    if (present) {
        write_byte(0x55);
        for (int i = 0; i < 8; ++i) write_byte(rom[i]);
        write_byte(0xbe);
        for (int i = 0; i < 9; ++i) scratch[i] = read_byte();
    }
    taskEXIT_CRITICAL(&bus_mux);
    if (!present) return false;
    if (crc8(scratch, 8) != scratch[8]) return false;
    int16_t raw = (int16_t)((scratch[1] << 8) | scratch[0]);
    *temperature = raw / 16.0f;
    return *temperature > -55.0f && *temperature < 125.0f;
}
