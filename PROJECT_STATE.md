# Project state: v0.14 normal control

Updated: 2026-12-05

## Implemented

- Approved hot-water behavior is now implemented: boost drives the mixing
  valve closed, then normal control resumes when boost ends. Source selection
  remains automatic and cost-based; oil is not added automatically when
  electricity is cheaper. The existing oil `ON` override explicitly adds oil,
  `OFF` blocks it, and `AUTO` returns to cost-based selection.
- Oil start/stop limits and electric start/stop margins are configurable,
  validated and stored in NVS. The firmware API exposes them, and clicking
  the boiler temperature in the HMI opens the limit editor.
- A master automation override is exposed in the HMI/API. In override mode,
  the explicit oil/electric switches are used while sensor, temperature and
  motor safety limits remain active.
- SNTP time synchronisation and the local Finnish timezone were added. A
  calibration request is scheduled once per local day at 00:00 when the
  controller is in a safe normal state. Manual and automatic successful
  calibrations record a persisted completion timestamp and source.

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
- Firmware HMI now includes the approved process-flow overlay: two direction
  arrows and animated flow dashes restricted to exposed pipe sections. The
  overlay does not run through the valve-position or underfloor-heating cards.
- Firmware `main/local_hmi.inc` is now generated directly from the current
  local HMI source with `tools/generate_local_hmi_inc.js`; the device HMI and
  local preview therefore share the same current markup and behavior.
- Firmware now stores and applies the base-curve factor (0.4–1.0) in NVS and
  accepts it through `/api/control`; the HMI curve buttons now send the value
  to the controller instead of keeping it only in browser storage.
- Firmware HMI now contains the HAN and oil-tank cards and their read-only API
  routes. The routes use optional Kconfig URLs with a 5-second timeout and
  return an explicit unavailable response when not configured.
- Firmware now has `/oil-history`, a three-chart oil/electricity/outdoor view
  with aligned dates, hover values and a Finnish/English language button.
- The HTTP server URI table was expanded to 32 entries. The previous default
  capacity was too small for the current route set, so `/api/state`, control
  and OTA handlers were silently left unregistered and returned 404.
- The HMI now handles the legacy HTML control buttons after the embedded HMI
  script is loaded; oil, electric and boost buttons now send their commands.
- Hot-water boost now activates the selected cheaper heat source immediately.
  It bypasses the electric minimum-off delay for boost startup, while the
  minimum-on time and normal safety limits remain active.

## Local preview HMI

- The local preview is served by `tools/hmi_preview_server.js` at port 8091.
  The same HMI asset is embedded into the device firmware through
  `main/local_hmi.inc`, generated from the local HMI source and sent once by
  the firmware root handler. The old duplicate HMI injector was removed.
- The local HMI has the expanded control card, electricity/oil price fields,
  manual offset controls, transfer-period display and Finnish/English labels.
- The local and firmware HMI now share the HAN and oil-tank card structure.
- The local oil-tank card refreshes translated labels immediately when the
  language changes, and the local oil-history page has its own language button.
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
- Smallest application partition: 960 KiB; latest build used `0xdee60` bytes,
  leaving `0x111a0` bytes free.
- The physical device uses a 4 MiB partition table with `ota_1` at `0x210000`.
  The verified application image was flashed to that active slot over USB.
- The device boots, connects to Wi-Fi/MQTT, and serves `/`, `/api/state` and
  `/ota` successfully after the URI-capacity fix.
- Boost test: PASSED; electric source became active immediately during boost,
  and boost was switched off after the test.

## Release-process requirement

- `docs/RELEASE_GATE.md` is mandatory for future firmware changes and other
  production-device projects. It records the incident in which the HTTP URI
  handler table was too small for the expanded route set. Future releases must
  verify HMI parity, API route capacity, chip/partition compatibility, image
  size, rollback availability and post-flash smoke tests before a production
  flash.
- New ideas must follow `docs/CHANGE_EVALUATION.md`, which maps each change
  across frontend, API/data, firmware control, hardware, simulator, history
  and release layers before implementation.

## Not tested

- USB flash to the identified ESP32 on VivoBook COM3: PASSED; write verified.
- HTTP smoke test on the device: `/` 200, `/api/state` 200, `/ota` 200.
- No physical relay, stepper, sensor, or long-running runtime test.
- HMI was checked with the local Node preview and the complete ESP-IDF build.
- JavaScript syntax check and `git diff --check`: PASSED.
- Firmware build after the control, calibration, HMI and URI-capacity changes:
  PASSED.
- Latest application SHA-256:
  `988ba05428b8bdf0829b14e8c89a07d386e2f88d9e899598a3acc368921355ed`.

## Planned

- Physical verification is still required for the new hot-water valve-close
  behavior, source override semantics, configurable thresholds and midnight
  calibration. The corrected binary is flashed and the HTTP/API smoke test
  passes; this is not a substitute for the physical safety test.

- HAN, oil-tank and oil-history URLs are configured only in the local ignored
  `sdkconfig` for this build. The daily electricity-price-history URL remains
  empty because its current source is a database proxy rather than a
  controller-reachable HTTP endpoint. Device-side electricity/oil/outdoor
  history integration is explicitly deferred to a later change; it is not
  part of the current flash scope.

## Interactive simulator

- Implemented locally in simulator/ as a browser-only static application.
- It currently simulates heater and burner controls, automatic/manual valve
  behavior, setpoint, outdoor temperature, spot price, accelerated time,
  temperature history, PD terms, sensor faults and communication faults.
- It has no connection to the physical boiler or controller API.
- It is running locally on the Win11 development machine at
  http://127.0.0.1:8092/. GitHub Pages publication is not done yet.

## HMI API socket fix (2026-12-06)

- Implemented in `main/web.c` and `main/local_hmi.inc`; not flashed to hardware.
- Disabled the legacy duplicate firmware HMI state pollers.
- The active HMI now uses one `/api/state` poller with a 2.5-second timeout and
  an in-flight guard, so a slow request cannot create a queue of new requests.
- HAN polling is protected against overlap and runs every 15 seconds instead of
  every 3 seconds. Oil polling remains at 60 seconds.
- Increased the ESP-IDF HTTP server socket limit from 3 to 6 as a safety margin.
- Build PASSED. Application binary size is `0xe2eb0` bytes in a `0xf0000`
  byte app partition, leaving `0xd150` bytes free.
- New binary SHA-256:
  `94894f67e35e90b246e3f7ab02de9c63a184c1f9af15864be54bf481185516f5`.
- Physical flash and runtime relay/boost testing are still pending explicit
  approval and must be performed as a separate release step.

## Device upstream removal (2026-12-06)

- The device firmware no longer registers HAN, oil-tank, oil-history,
  electricity-price-history or device history proxy routes.
- The embedded device HMI no longer renders the HAN/oil cards or polls those
  upstream services. The local dashboard keeps those features separately.
- `/api/state`, `/api/control`, `/health`, `/ota` and the device control HMI
  remain available.
- Firmware build: PASSED; application size `0xdf280` bytes in a `0xf0000`
  byte app partition, leaving `0x10d80` bytes free.
- New binary: `build/boiler_iot_idf-device-no-upstreams.bin`.
- SHA-256: `0fd9f8d11870855adc4861d90c7cfbd106883998d3ee17b578caeaea29eb2132`.
- The binary was copied to Windows but has not been flashed.

## MQTT curve-factor command (2026-12-07)

- Implemented in `main/network.c`: MQTT commands now accept
  `base_curve_factor` in the same range as the HTTP API (`0.4`–`1.0`).
- The value is persisted in NVS as `curve_factor` and is included in the
  published MQTT state, so tablet/backend views can read it back.
- Firmware build: PASSED; application size is `0xdfce0` bytes in a `0xf0000`
  byte app partition, leaving `0x10320` bytes free.
- Binary: `build/boiler_iot_idf.bin`.
- SHA-256: `e592edb0d4f298074416506705fc5b36a4d19ecd62fefa9a84f15a249dff074f`.
- Copied to Windows Downloads as
  `boiler_iot_idf-mqtt-curve-factor.bin`.
- Flashed to the controller and physically verified by the Product Owner:
  curve-factor control from the Huawei tablet now works.
- Other controls and long-running behavior are not covered by this specific
  verification.
