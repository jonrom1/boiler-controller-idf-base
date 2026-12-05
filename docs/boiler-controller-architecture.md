# Boiler controller architecture

This document separates connections verified from the ESP-IDF firmware from
connections that still require a hardware inspection.

## Verified firmware architecture

```mermaid
flowchart LR
    S[DS18B20 sensors<br/>1-Wire GPIO4] -->|boiler / outgoing / returning| ST[Shared boiler state]
    W[Wi-Fi + MQTT] --> ST
    H[HTTP HMI / API / OTA] --> ST
    ST --> C[Control task<br/>500 ms]
    C -->|oil_enable| R[Oil relay output<br/>GPIO16]
    C -->|stepper speed / direction| M[Stepper task]
    M --> D[External stepper driver<br/>model not defined in firmware]
    D --> V[Motorised mixing valve]
    L[Closed limit switch<br/>active LOW, GPIO33] --> M
    M --> ST
    E[Electric heater command<br/>configured MQTT topic] --> Q[External electric-heater controller]
```

## GPIO and signal table

| Function | ESP32 GPIO | Firmware behavior | Hardware detail still needed |
|---|---:|---|---|
| 1-Wire temperature bus | 4 | Internal pull-up enabled; three fixed DS18B20 ROMs | External pull-up value, sensor cable topology and supply |
| Oil relay command | 16 | Output; `HIGH=ON`, `LOW=OFF` | Relay module polarity, isolation and safety interlock |
| Stepper DIR | 26 | A4988 `DIR`; `HIGH` for positive direction, `LOW` for negative | Physical valve direction still depends on motor wiring |
| Stepper STEP/PULSE | 27 | A4988 `STEP`; 5 µs high pulse | Driver input voltage, pulse limits and wiring |
| Stepper ENABLE | 25 | A4988 `ENABLE`; active LOW, LOW enables driver | Confirm the installed board's enable behavior |
| Closed limit switch LS01 | 33 | Input with internal pull-up; active when GPIO reads LOW | Switch contact wiring, common reference and mechanical position |

## Stepper behavior verified in source

- Closed/reference position is `0`.
- Open position is `-620` steps.
- Positive steps move toward the closed limit; negative steps move open.
- Startup performs a closed-limit calibration before normal movement.
- Calibration searches for the limit for at most 700 steps, with a 200 ms delay
  between pulses.
- After finding the limit, calibration applies 20 additional tightening steps.
- A fallback calibration returns to the closed limit and then backs off to
  position `-30`.
- Normal movement is inhibited when calibration fails or stepper control is
  disabled.
- The closed limit stops positive movement immediately in the task loop.
- Normal speed is limited by the configured runtime range of 0.5–5.0 steps/s;
  the network command accepts a limit from 0.1–20.0.
- The driver is disabled when there is no movement.

## A4988 driver mapping

The installed driver is an A4988. The firmware-level mapping is therefore:

```mermaid
flowchart LR
    E[ESP32] -->|GPIO26 DIR| A[A4988]
    E -->|GPIO27 STEP| A
    E -->|GPIO25 ENABLE active LOW| A
    E ---|GND common| A
    A -->|1A / 1B / 2A / 2B| M[Stepper motor]
    VM[Motor supply VMOT] --> A
    VL[Logic supply VDD 3.3 V] --> A
    A -->|mechanical valve| V[Mixing valve]
    LS[LS01 contact to GPIO33<br/>input pull-up, active LOW] --> E
```

The standard A4988 pins that must be accounted for in the physical drawing are
`VMOT`, `GND`, `VDD`, `1A`, `1B`, `2A`, `2B`, `STEP`, `DIR`, `ENABLE`,
`RESET`, `SLEEP`, `MS1–MS3` and the second `GND`. The firmware only actively
drives `STEP`, `DIR` and `ENABLE`; the state of `RESET`, `SLEEP` and the
microstep pins is not specified in this source tree.

## Important hardware gaps

The firmware does **not** identify the following items:

- A4988 motor supply voltage and current-limit setting;
- motor winding/coil pin order;
- whether the driver uses 3.3 V-compatible logic;
- shared ground and any level shifting or isolation;
- relay board type, mains-side interlock and emergency stop chain;
- limit-switch contact type and physical fail-safe arrangement;
- valve mechanical end stops and the meaning of the 20-step tightening move.

Therefore this is currently a verified **logical wiring diagram**, not a safe
electrical installation diagram. The missing hardware details must be checked
from the actual cabinet, driver labels and meter/continuity measurements before
changing GPIO assignments or flashing motion-control changes.
