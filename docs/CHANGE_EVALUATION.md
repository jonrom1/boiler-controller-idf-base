# Change evaluation workflow

Every new idea is evaluated before implementation. The goal is to identify
all affected layers before a front-end change accidentally becomes a firmware
or production-device change.

## 1. Classify the idea

Choose one or more areas:

| Area | Typical change | Main locations |
|---|---|---|
| Frontend | layout, labels, colors, interactions | `tools/hmi_preview_server.js`, generated HMI |
| API/data | new value or command | `main/web.c`, `main/network.c`, API contract |
| Control logic | source selection, boost, limits, safety | `main/control.c`, `main/app_state.*` |
| Hardware | GPIO, sensor, relay, stepper behavior | `main/app_config.h`, `main/stepper.*` |
| History/backend | persistence, aggregation, upstream data | history proxy, database integration |
| Simulator | virtual time, faults, simulated physics | `simulator/` and simulator adapter |
| Release | build, OTA, partition, rollback | `docs/RELEASE_GATE.md`, release tooling |

## 2. Answer the impact questions

For every idea, record:

1. What does the user want to see or control?
2. Is the required data already available?
3. If not, where is it created: sensor, firmware, MQTT, database or proxy?
4. Does the API need a new field, command or route?
5. Does control logic or safety behavior change?
6. Must the simulator model the same behavior?
7. Which HMI surfaces change: local, simulator and device?
8. What can be tested automatically, in simulation and physically?
9. Does the change affect NVS, OTA size, partitions or rollback?

## 3. Use explicit lifecycle states

Each change must be marked separately as:

- **Planned**: requirement and impact analysis written.
- **Implemented**: source changes complete.
- **Audited**: security, API, resource and regression review complete.
- **Simulated**: simulator behavior tested.
- **Built**: firmware and generated HMI build successfully.
- **Physically tested**: controlled device test completed.
- **Released**: version, hash and rollback information recorded.

Simulation never counts as physical testing.

## 4. Implementation order

Use this order for a cross-layer feature:

```text
Requirement
  → API/data contract
  → firmware/control logic
  → simulator model
  → shared HMI
  → automated tests
  → firmware build
  → controlled device test
```

The HMI may be prototyped first, but it must clearly show unavailable or
simulated data instead of silently inventing a backend value.

## 5. Example: new forecast value

```text
Forecast idea
  → weather data source
  → firmware state and validity flag
  → /api/state contract
  → local HMI and device HMI
  → simulator input
  → control-logic test
  → physical verification if it affects heating
```

This workflow is mandatory for changes that can reach a production device.
