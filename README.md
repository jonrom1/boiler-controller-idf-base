# Boiler Controller — ESP-IDF
<img width="946" height="865" alt="git" src="https://github.com/user-attachments/assets/de2619a6-8a12-42d9-841e-701615b0528e" />


Native ESP-IDF firmware and browser-based development tools for an ESP32-based
boiler controller. The production baseline is `v0.14-normal-control`; the
current local `main` commit is `faeccc2` (`Sync controller firmware HMI and
physics simulator`).

The repository contains three related layers:

- **Controller firmware** — local heating control, sensors, mixing valve,
  relays, MQTT state/commands and the embedded HMI.
- **Local HMI preview** — a Node.js server for developing the same HMI without
  connecting to the physical controller.
- **Interactive simulator** — a browser-only model for testing HMI states,
  controls, simulated faults and data flows with generated input data.

This is an experimental, AI-assisted and human-reviewed project. It is not a
certified safety product. Validate the firmware on a bench before connecting
it to a live heating system.

**[Open the live interactive HMI simulator](https://jonrom1.github.io/boiler-controller-idf-base/)**

The Pages site is a browser-only simulation. It does not connect to a real
boiler, controller, MQTT broker or home network.

## Current status

- ESP-IDF project for ESP32
- Build verified with ESP-IDF v5.4.2
- Local control continues during Wi-Fi or MQTT interruptions
- OTA update support with rollback-capable partitions
- Embedded responsive process diagram based on the original inline SVG
- Finnish/English HMI language selection
- Browser-only interactive simulator is available under simulator/
- Direct local HMI controls for oil/electric overrides, boost, 0.1 °C offset
  adjustment and valve calibration
- Persisted base-curve factor adjustment from 0.4 to 1.0
- No experimental optimization offset, optimization modes, optimization MQTT
  topic, optimization persistence or NTP optimization timestamp

## Main functions

- DS18B20 / 1-Wire temperature sensing and validation
- Heating curve and temperature offset control
- Oil burner and electric-heater control
- Electric-heater hysteresis with approximately `setpoint +5 °C` on and
  `setpoint +10 °C` off thresholds
- Minimum electric-heater on/off times of 180 seconds
- Stepper-driven mixing-valve control, calibration and limit-switch handling
- MQTT state, commands, availability and command acknowledgements
- Local HTTP dashboard, diagnostics and OTA upload

## Architecture

- `sensors` — 1-Wire temperature conversion and validation
- `stepper` — command queue, calibration, fallback and pulse generation
- `control` — heating curve, offset, boost, energy selection and relays
- `network` — Wi-Fi, MQTT, state publishing and reconnect handling
- `ota` — network firmware update handling
- `web` — local HMI, state API and OTA page
- shared application state protected by a FreeRTOS mutex

The project uses native ESP-IDF. It does not use Arduino or ESP-NOW.

## System overview

The controller is designed to keep the basic heating control local. Wi-Fi,
MQTT and the browser HMI provide monitoring and commands, but they are not the
only control loop. The main firmware areas are:

- **Sensors** — DS18B20 / 1-Wire temperature acquisition and validation.
- **Control** — heating curve, offset, boost, heating-source selection and
  relay decisions.
- **Stepper** — mixing-valve movement, calibration, limit handling and
  fallback behavior.
- **Network** — Wi-Fi, MQTT state, availability, commands and acknowledgements.
- **Web** — local HMI, state endpoint, health probe and OTA page.
- **OTA** — update handling and the configured ESP-IDF partition/rollback
  mechanism.

The firmware and the simulator are intentionally separate. The simulator is a
safe open test environment; it does not prove that the real boiler, sensors,
relays, valve or safety interlocks behave correctly.

The HMI also contains a process view and a floor-plan view. The repository may
include a project-specific floor-plan asset under `assets/`; it is UI material
for this installation, not a general building template. Remove or replace
private floor plans before sharing the repository publicly.

## Interactive simulator

The `simulator/` directory serves the same HMI source as the firmware, using
the original inline SVG and local HMI asset. It does not connect to a boiler,
MQTT broker or device API; the state and control endpoints are simulated
locally. It models boiler temperature, the mixing valve, supply/return
temperatures, energy price input, accelerated time and simulated faults. The
thermal values are engineering assumptions for interactive testing, not a
validated model of the building or boiler.

Run the local HMI simulator with two terminals:

    PORT=8093 node simulator/server.js
    BOILER_IOT_HOST=127.0.0.1 BOILER_IOT_PORT=8093 BOILER_PREVIEW_PORT=8092 BOILER_SIMULATION_UI=1 node tools/hmi_preview_server.js

Then open http://127.0.0.1:8092/. It is a safe demonstration and development
environment, not a validated thermal model.

## Web interface

- `/` — process HMI with live temperatures, valve position and relay states
- `/api/state` — JSON state snapshot
- `/api/control` — direct device control endpoint; requires the confirmation
  header `X-Boiler-Control-Confirm: apply`
- `/health` — health probe
- `/ota` — browser-based firmware upload

The HMI uses inline SVG rather than a raster image or Canvas. The original
viewBox, geometry, fonts, colors and stroke widths are retained, and the SVG
scales with its width and height attributes without CSS transform scaling.
The language button switches between Finnish and English and stores the choice
in the browser.

## MQTT

Default base topic:

```text
boiler/heatcontroller
```

The firmware publishes retained state and availability information and accepts
the normal control and diagnostic commands on the configured command topic.
Example command payload:

```json
{"offset":2,"outdoor":-5,"spot_price":4.1,"transfer_price":4.65,"oil_price":12.2,"boost":false}
```

Diagnostic command examples:

```json
{"request_id":1,"command":"force_state"}
{"request_id":2,"command":"calibrate"}
{"request_id":3,"command":"stepper_disable"}
{"request_id":4,"command":"stepper_enable"}
{"request_id":5,"command":"stepper_reset"}
{"request_id":6,"command":"stepper_set_speed","value":2.0}
```

Relay commands retain their diagnostic behavior and do not bypass the normal
automatic safety and control logic.

## Configuration

Configure deployment-specific Wi-Fi and MQTT values with:

```sh
idf.py menuconfig
```

Use the **Boiler IoT settings** menu. Local `sdkconfig` files and generated
firmware artifacts are intentionally excluded from Git. Never commit Wi-Fi
passwords, MQTT credentials, private IP addresses, device identifiers or
production firmware images.

The main configurable values are:

| Setting | Purpose |
| --- | --- |
| `BOILER_WIFI_SSID` / `BOILER_WIFI_PASSWORD` | IoT WLAN credentials |
| `BOILER_STATIC_IP*` | Optional static IPv4 address, netmask, gateway and DNS |
| `BOILER_MQTT_URI` | MQTT broker URI, normally `mqtt://host:1883` |
| `BOILER_MQTT_USERNAME` / `BOILER_MQTT_PASSWORD` | MQTT authentication |
| `BOILER_MQTT_BASE_TOPIC` | State, availability and command topic namespace |
| `BOILER_ELECTRIC_COMMAND_TOPIC` | Topic used for the electric-heater command integration |
| `BOILER_HISTORY_URL` | Optional upstream history source for builds that enable it |
| `BOILER_HAN_STATUS_URL` | Optional HAN status source |
| `BOILER_OIL_STATUS_URL` | Optional oil-tank status source |
| `BOILER_OIL_HISTORY_URL` | Optional oil history source |
| `BOILER_PRICE_HISTORY_URL` | Optional daily price-history source |

These are ESP-IDF `menuconfig` settings, not public defaults. Keep real
passwords, broker addresses, private IPs, device identifiers and local API
URLs in the ignored `sdkconfig` file or another deployment secret store. Do
not commit them to GitHub.

## Build

Use a compatible ESP-IDF environment:

```sh
idf.py set-target esp32
idf.py build
```

The application binary is generated at:

```text
build/boiler_iot_idf.bin
```

The optional Node.js preview uses `BOILER_IOT_HOST` and `BOILER_IOT_PORT` for
the IoT backend. Keep those values in the local shell environment rather than
committing private network addresses.

For a complete serial/browser flash image, generate or use the merged image
with the bootloader, partition table and application at their configured
offsets. Do not flash a device until the target and recovery procedure have
been verified.

## Safety and validation

Before deployment, verify at minimum:

- relay polarity and electric-heater behavior
- oil-burner interlock behavior
- stepper direction and valve calibration
- limit-switch operation
- all configured DS18B20 sensors and failure handling
- MQTT command semantics
- OTA image verification and rollback
- behavior during Wi-Fi, MQTT and power interruptions

No physical hardware test or production safety certification is implied by a
successful build.

## Release and repository status

The production baseline is kept separate from experimental work:

- `main` — frozen production-baseline source tree.
- `production-v0.14-normal-control-20261205` — baseline tag.
- `production-baseline-2026-12-10` — GitHub publication branch for the reviewed
  baseline.
- `development/*` — experimental HMI, simulator and integration work.

The simulator can be changed and tested without flashing the production
controller. A firmware release still requires the release gate in
[`docs/RELEASE_GATE.md`](docs/RELEASE_GATE.md), including build, HMI/API,
partition, rollback and controlled hardware checks.

## Development note

This project is developed with AI assistance and reviewed by the maintainer.
The maintainer remains responsible for source review, configuration, testing,
deployment and safe operation of connected heating equipment.

## License

MIT License. See `LICENSE`.
