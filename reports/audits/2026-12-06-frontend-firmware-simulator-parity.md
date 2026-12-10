# Frontend/backend parity audit

Date: 2026-12-06  
Source commit: `71617df` (`Add live simulator link and startup instructions`)  
Scope: simulator `8092`, local dashboard `8091`, device HMI `8090`, firmware
source in `main/` and `tools/hmi_preview_server.js`.

This is an audit, not a firmware release. No physical device was flashed.

## Evidence

The Windows endpoints were queried read-only:

| Endpoint | HTTP | HTML size | Finding |
|---|---:|---:|---|
| `127.0.0.1:8090` | 200 | 46,303 B | device HMI; old visual layout |
| `127.0.0.1:8091` | 200 | 43,047 B | local dashboard; old visual layout plus dashboard data |
| `127.0.0.1:8092` | 200 | 82,077 B | current simulator HMI and simulation controls |

The device `/api/state` reported `boiler-iot-idf v0.14-normal-control` and
build `firmware-hmi-parity-20261205`. Its JSON state contains the core control
fields, but not the simulator-only thermal model fields.

The simulator state additionally contains `slab_temperature`,
`indoor_temperature`, `floor_transfer_kw`, `slab_charge_kw`,
`floor_to_room_kw`, building-loss values, energy counters and simulator
physics settings.

## Role review

### Architecture

The simulator currently combines two different layers:

1. the shared HMI/process SVG and device-like control cards;
2. a simulator-only physics/control panel and thermal state model.

That is a valid development structure, but the boundary is not yet an
explicit API contract. The simulator must not be treated as a drop-in firmware
frontend merely because it uses the same SVG.

### Frontend

The following visual/function groups are candidates for the device HMI:

- current process SVG and flow arrows;
- boiler temperature, active limit and heat-source status;
- oil/electric status indicators and limit summaries;
- hot-water status and remaining time;
- outdoor/forecast/source card;
- setpoint, offset and transfer-period information;
- motor state and calibration button;
- heating-source settings with reset/save/cancel;
- automation mode control;
- language switching and the current history links.

The following are simulator-only and must not be copied to the device as-is:

- time speed, pause and reset;
- synthetic indoor and slab temperatures;
- slab charge, floor-to-room transfer and building-loss physics;
- simulation energy counters;
- sensor-fault and network-fault injectors;
- simulator-only heating-model parameters.

### Backend/integration

Firmware already exposes or accepts most real control values:

- `/api/state`;
- `/api/control`;
- offset, boost, outdoor temperature and forecast inputs;
- spot, transfer and oil prices;
- oil/electric override modes;
- heating-source limits persisted through NVS;
- calibration and stepper commands;
- `/api/history`, `/api/han`, `/api/oil` and history proxy endpoints.

The simulator uses `/api/simulate` for controls that have no equivalent in
firmware. That endpoint must remain simulator-only.

### Safety/security

The device control surface changes heating and relay behaviour. A simulator
button test is not evidence that a physical command is safe. Before porting
controls, the firmware API needs negative tests for malformed values, stale
prices/weather, automation override, calibration while hot-water mode is
active, and relay/override precedence.

The current frontend uses a confirmation header, but the firmware endpoint is
still a local-network control surface without user authentication. It must not
be exposed through an unauthenticated public reverse proxy.

### Test/release

The local device-parity dashboard on `8091` was updated from the current HMI
source and was checked against the live device API on `8090`. It contains the
boiler status card, active limit, heat-source settings, HAN/oil cards and
device-capable controls, while `simulation-controls` is absent as intended.
The live device still reports the earlier `firmware-hmi-parity-20261205`
build, so the physical device HMI has not yet been updated by this audit.

## Transfer classification

| Feature | Simulator | Local dashboard | Firmware/API | Decision |
|---|---|---|---|---|
| Process SVG/HMI layout | implemented | current device-parity HMI in `8091` | embedded HMI source present | build/flash only after approval |
| Boiler/source cards | implemented | current in `8092` | state fields exist | portable |
| Heating limits | simulated and editable | current UI | API + NVS support | portable, requires physical safety tests |
| Oil/electric/auto controls | simulated | control proxy | `/api/control` support | portable, verify precedence |
| Boost/hot water | simulated | control proxy | API/state support | portable, verify valve and source behaviour |
| Calibration | simulated | control proxy | stepper command support | portable, physical test required |
| Manual offset | simulated | control proxy | API + NVS support | portable |
| Base-curve factor | UI and simulator input | current source UI | API + NVS support exists | source-portable; live HMI parity requires rebuild/verification |
| Slab/indoor/energy physics | simulator only | simulator only | no measurements/state fields | do not port as real values |
| Pause/reset/time speed | simulator only | simulator only | no equivalent | do not port |
| Fault injection | simulator only | simulator only | no safe equivalent | do not port |
| HAN/oil/history cards | proxy data | dashboard proxy | upstream proxy endpoints | portable only where upstream is configured |

## Follow-up verification

Read-only checks completed after the local dashboard transfer:

- `node --check tools/hmi_preview_server.js`: `PASSED`.
- `node --check simulator/server.js`: `PASSED`.
- `git diff --check`: `PASSED`.
- HMI generation comparison: `PASSED`; generated `main/local_hmi.inc` is
  unchanged by a repeat generation.
- Local `8091` page markers: `PASSED`; status/settings/HAN/oil elements are
  present and simulator-only controls are absent.
- `8091/api/state` versus `8090/api/state`: `PASSED` for the tested common
  state contract, including firmware/build identifiers, limits, source,
  prices, offsets and calibration state.
- ESP-IDF firmware build: `PASSED`. Application image is `0xe3560` bytes in
  a `0xf0000` byte app partition, leaving approximately 5% free.
- Build warning: `NOT BLOCKING`; `network.c` has an unused local `netif`
  variable.

### Final API URL audit

The firmware route table itself is within capacity: 13 unique HTTP routes are
registered against `max_uri_handlers=32`. The device-capable HMI calls only
routes that exist on the firmware (`/api/state`, `/api/control`,
`/api/history`, `/api/han`, `/api/oil`, `/api/oil-history` and
`/api/oil-price-history`). The simulator-only `/api/simulate` call is not
included in the non-simulation HMI.

One release blocker was found in the active build configuration:

- `CONFIG_BOILER_HISTORY_URL` is configured.
- `CONFIG_BOILER_HAN_STATUS_URL` is configured.
- `CONFIG_BOILER_OIL_STATUS_URL` is configured.
- `CONFIG_BOILER_OIL_HISTORY_URL` is configured.
- `CONFIG_BOILER_PRICE_HISTORY_URL` is empty.

Consequently, the firmware route `/api/oil-price-history` cannot provide the
electricity/outdoor daily history to the device HMI and returns the configured
"upstream is not configured" error. The local 8091 dashboard can still show
the data through its own database path, which is why this gap is not visible
there. The price-history upstream URL must be deliberately configured and
read-only tested before claiming full device HMI parity.

The newly built host artifact is `build/boiler_iot_idf.bin`. It has not been
flashed.

## Gate result

`FAILED` for direct simulator-to-firmware transfer: the three runtimes are
not currently parity-aligned.

`PASSED` for a planned staged transfer of the device-capable HMI controls,
provided the generated firmware HMI, API contract and physical safety tests are
handled as separate gates.

`PASSED`: source HMI generation, host syntax checks, diff check, local
device-parity page check, common API read-only comparison, route-capacity
review and ESP-IDF build.

`DEFERRED BY PRODUCT OWNER`: `CONFIG_BOILER_PRICE_HISTORY_URL` and the
device-side electricity/oil/outdoor history integration are intentionally
excluded from the current flash scope. They must be configured and tested as
a separate later change before claiming full history parity.

`NOT RUN`: device HMI comparison after flashing, physical command tests and
rollback test.

Correction: an earlier draft of this audit incorrectly classified the base
curve factor as firmware-blocked. Source inspection confirms that the firmware
setter and NVS persistence already exist; only live HMI parity remains
unverified.

## Recommended next sequence

1. Freeze the current `8092` HMI as the development reference.
2. Mark each element as `device-capable` or `simulator-only` in the API
   contract.
3. Generate `main/local_hmi.inc` from the approved HMI source.
4. Build all firmware artifacts and inspect URI/heap/stack margins.
5. Run host/API negative tests and a read-only device comparison.
6. Only after approval, flash the identified device and run the physical
   acceptance checklist.

Kypsyystaso: simulator behavior is `HOST_TESTED` for the tested local paths;
the HMI parity package is `PROPOSED` until rebuilt and physically verified.
