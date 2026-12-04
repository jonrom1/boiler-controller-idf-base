# Project state: v0.14 normal control

Updated: 2026-12-04

## Implemented

- Complete ESP-IDF project assembled from the v0.12 source tree.
- v0.14 control sources integrated.
- Experimental optimization offset, modes, persistence, MQTT topic and NTP
  calibration timestamp removed.
- Boost, normal MQTT commands, OTA, web server, sensors, stepper control and
  electric-heater hysteresis retained.
- Electric heater thresholds retained at setpoint +5 °C / +10 °C with 180 s
  minimum on/off times.
- Local web HMI now uses the original `boiler-process-v2.svg` as inline SVG.
  The original viewBox, geometry, fonts, colors and stroke widths are retained;
  the SVG scales responsively with width/height attributes and no CSS transform.
- HMI is intentionally limited to the process diagram and live values so it
  fits the display without scrolling or rasterization.
- HMI language can be switched between Finnish and English with the button in
  the top-right corner; the selection is stored in browser localStorage.
- Repository defaults use placeholders; local `sdkconfig` remains ignored.

## Tested

- ESP-IDF build: PASSED on Win11 with ESP-IDF v5.4.2.
- Target: ESP32.
- Application binary: `build/boiler_iot_idf.bin`.
- A merged full-flash image was also generated as
  `build/boiler_iot_idf-merged.bin` for a browser/serial flasher that expects
  one image at offset `0x0`.
- Smallest application partition: 960 KiB; build used `0xd3150` bytes,
  leaving `0x1ceb0` bytes free.

## Not tested

- No flash or OTA performed.
- No physical relay, stepper, sensor, MQTT or long-running runtime test.
- HMI was checked with the local Node preview and the complete ESP-IDF build.
- The new binary was copied to the Win11 project build directory for manual
  flashing; no device flash was performed by Codex.
- Current device remains on the existing v0.14 firmware.
