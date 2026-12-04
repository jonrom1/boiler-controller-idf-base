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
- HMI now exposes a visible `OTA` link to the browser firmware update page.
- LS01 now uses the live `limit` state from the firmware API: active limit
  switch is shown red, inactive limit switch green.
- Repository defaults use placeholders; local `sdkconfig` remains ignored.

## Tested

- ESP-IDF build: PASSED on Win11 with ESP-IDF v5.4.2.
- Target: ESP32.
- Application binary: `build/boiler_iot_idf.bin`.
- A merged full-flash image was also generated as
  `build/boiler_iot_idf-merged.bin` for a browser/serial flasher that expects
  one image at offset `0x0`.
- Smallest application partition: 960 KiB; latest build used `0xce410` bytes,
  leaving `0x21bf0` bytes free.

## Not tested

- OTA update was performed successfully through the Win11 local web endpoint.
- No physical relay, stepper, sensor, MQTT or long-running runtime test.
- HMI was checked with the local Node preview and the complete ESP-IDF build.
- The latest binary includes the LS01 indicator fix and OTA link; SHA-256:
  `29e0df50653beaac92d568a8c280a48aa74a536232f685c778bf0a9b69b32f8c`.
- Current device is running the updated v0.14 firmware.
