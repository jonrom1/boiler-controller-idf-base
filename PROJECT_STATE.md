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
- Firmware `/api/state` and MQTT state now expose the numeric `forecast` value
  and `forecast_valid` flag. The existing forecast-based control calculation
  was already present and remains unchanged.
- Firmware HMI now shows outdoor temperature, numeric forecast and the active
  temperature source in a dedicated weather card.

## Local preview HMI

- The local preview is served by `tools/hmi_preview_server.js` at port 8091.
  The same HMI asset is embedded into the device firmware through
  `main/local_hmi.inc`, generated from the local HMI source and sent once by
  the firmware root handler. The old duplicate HMI injector was removed.
- The local HMI has the expanded control card, electricity/oil price fields,
  manual offset controls, transfer-period display and Finnish/English labels.
- The outdoor-temperature card includes an `ⓘ` toggle for the base-curve
  explanation; the explanation is hidden by default to save space.
- The local layout was adjusted downward to make room for the explanation.
  The original supply and return pipe positions at the three-way valve were
  restored after testing a lower pipe translation; the valve connections are
  therefore unchanged.
- The local preview and device HMI can now consume the numeric forecast fields.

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
- New history/control/forecast-HMI binary is built but not flashed or
  physically tested. Application SHA-256:
  `9595ee7f5b28ab141d5b25c63577c86f3bca64a0ba52e98d24276d701faac72a`.

## Planned

- Make the heating-curve parameters configurable in firmware. The current
  implementation uses a hard-coded curve `25.0 - 0.4 * outdoor`, clamped to
  25–40 °C. A future change should add validated base temperature and slope
  settings, NVS persistence, API commands and local HMI controls. This is not
  implemented yet.

## Interactive simulator

- Implemented locally in simulator/ as a browser-only static application.
- It currently simulates heater and burner controls, automatic/manual valve
  behavior, setpoint, outdoor temperature, spot price, accelerated time,
  temperature history, PD terms, sensor faults and communication faults.
- It has no connection to the physical boiler or controller API.
- It is running locally on the Win11 development machine at
  http://127.0.0.1:8092/. GitHub Pages publication is not done yet.
