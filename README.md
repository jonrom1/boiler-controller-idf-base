# Boiler Controller — ESP-IDF
<img width="946" height="865" alt="git" src="https://github.com/user-attachments/assets/de2619a6-8a12-42d9-841e-701615b0528e" />


Native ESP-IDF firmware for an ESP32-based boiler controller. This repository
is the current `v0.14-normal-control` baseline, including the stable control
logic and the embedded process HMI.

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
- Separate 24-hour history view for boiler, outgoing, returning and setpoint
- Oil/electricity/outdoor history view with aligned dates, hover values and a
  Finnish/English language button when optional upstreams are configured
- Browser-only interactive simulator is available under simulator/
- Direct local HMI controls for oil/electric overrides, boost, 0.1 °C offset
  adjustment and valve calibration
- Persisted base-curve factor adjustment from 0.4 to 1.0
- Optional read-only HAN and oil-tank cards through configured upstream URLs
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

## Interactive simulator

The simulator/ directory serves the same HMI source as the firmware, using
the original inline SVG and local HMI asset. It does not connect to a boiler,
MQTT broker or device API; the state and control endpoints are simulated
locally. It models boiler temperature, the mixing valve, supply/return
temperatures, energy price input, accelerated time and simulated faults.

Run the local HMI simulator with two terminals:

    PORT=8093 node simulator/server.js
    BOILER_IOT_HOST=127.0.0.1 BOILER_IOT_PORT=8093 BOILER_PREVIEW_PORT=8092 BOILER_SIMULATION_UI=1 node tools/hmi_preview_server.js

Then open http://127.0.0.1:8092/. It is a safe demonstration and development
environment, not a validated thermal model.

## Web interface

- `/` — process HMI with live temperatures, valve position and relay states
- `/history` — separate 24-hour temperature history view
- `/oil-history` — oil, electricity and outdoor history view
- `/api/state` — JSON state snapshot
- `/api/history` — proxied configured 24-hour history data
- `/api/han` — optional configured HAN status proxy
- `/api/oil` — optional configured oil-tank status proxy
- `/api/oil-history` — optional configured oil-history proxy
- `/api/oil-price-history` — optional configured daily price-history proxy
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

Set **24-hour history API URL** in the same menu when the controller should
show history through its own web interface. Keep the actual local URL in the
ignored `sdkconfig` file.

The optional **HAN status API URL**, **oil tank status API URL**, **oil history
API URL** and **daily price history API URL** enable the corresponding HMI
cards/routes. They must be reachable from the controller's network and return
the JSON fields expected by the HMI. They default to empty and are never
filled with private addresses in the repository.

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

## Development note

This project is developed with AI assistance and reviewed by the maintainer.
The maintainer remains responsible for source review, configuration, testing,
deployment and safe operation of connected heating equipment.

## License

MIT License. See `LICENSE`.
