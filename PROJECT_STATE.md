# Project state: v0.14 normal control

Updated: 2026-12-05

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
- Firmware HMI now includes a `History` link and `/history` view.
- Firmware `/api/history` proxies the configured 24-hour history API; the
  backend URL is supplied through `CONFIG_BOILER_HISTORY_URL` in local
  `sdkconfig` and is not committed.
- Firmware HMI now includes direct-device oil/electric overrides, boost,
  0.1 °C manual offset controls and motor calibration. These commands use the
  controller's own `/api/control` endpoint.

## Tested

- ESP-IDF build: PASSED with ESP-IDF v5.4.4.
- Target: ESP32.
- Application binary: `build/boiler_iot_idf.bin`.
- A merged full-flash image was also generated as
  `build/boiler_iot_idf-merged.bin` for a browser/serial flasher that expects
  one image at offset `0x0`.
- Smallest application partition: 960 KiB; latest build used `0xd0590` bytes,
  leaving `0x1fa70` bytes free.

## Not tested

- OTA update was performed successfully through the Win11 local web endpoint.
- No physical relay, stepper, sensor, MQTT or long-running runtime test.
- HMI was checked with the local Node preview and the complete ESP-IDF build.
- The latest binary includes the LS01 fix, direct HMI controls and history
  view; SHA-256:
  `f76e5b0902a4354af2ef45c346b65fd5bad8ed8f29dab15d2c2fbc77690b34b988`.
- New history/control-enabled binary is built but not flashed or physically
  tested.
