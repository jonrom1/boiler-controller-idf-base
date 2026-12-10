# Tasks

## Hot-water and control extensions

- Status: IMPLEMENTED / BUILD PASSED / PHYSICAL TEST NOT RUN
- Boost closes the mixing valve and restores normal PID-style control after
  boost.
- Automatic source selection remains price-based. Oil `ON` is an explicit
  additional source request; oil `OFF` blocks it; `AUTO` restores automatic
  selection.
- Oil/electric thresholds are validated and persisted in NVS.
- Master automation override is available through the HMI/API.

## Calibration scheduling

- Status: IMPLEMENTED / BUILD PASSED / PHYSICAL TEST NOT RUN
- SNTP and Finnish local timezone are configured.
- Daily calibration is requested at local 00:00 only when the controller is
  in a safe normal state and boost is inactive.
- Successful manual/automatic calibration records a persisted timestamp.

## Release gate

- Status: HTTP/API RECOVERED; physical device test still pending
- Binary: `build/boiler_iot_idf.bin`
- SHA-256: `f2bbd2f5ea31b12972578c5a62ca959b813bd52cf02363638bdd9fac8cfad86d`
- URI capacity fix flashed to the verified active `ota_1` slot at `0x210000`.
- HTTP smoke test passed for `/`, `/api/state` and `/ota`.
- HMI control-button event handling and immediate hot-water boost startup
  tested successfully on the device.
- Current binary SHA-256:
  `988ba05428b8bdf0829b14e8c89a07d386e2f88d9e899598a3acc368921355ed`
- Physical relay/stepper test still requires the user's controlled test window.

## Deferred history integration

- Status: DEFERRED BY PRODUCT OWNER
- The device-side daily electricity-price-history upstream URL is not
  configured in the current build.
- Oil/electricity/outdoor history integration will be handled as a separate
  later change and is excluded from the current flash scope.

## Process requirement

- Status: DOCUMENTED
- Follow [`docs/RELEASE_GATE.md`](docs/RELEASE_GATE.md) for every future
  firmware or production-device update.
- A compiler-successful build must not be treated as release-safe without API,
  HMI, partition, rollback and controlled hardware checks.
- Use `docs/CHANGE_EVALUATION.md` for every new feature idea and record planned,
  implemented, audited, simulated, built and physically tested states separately.

## Tablet MQTT curve factor

- Status: IMPLEMENTED / BUILD PASSED / FLASHED / CURVE CONTROL VERIFIED
- `network.c` now accepts and persists `base_curve_factor` from the MQTT
  command topic and publishes it in MQTT state.
- APK already routes the physical tablet through the backend's `/api/command`.
- Binary: `build/boiler_iot_idf.bin`.
- SHA-256: `e592edb0d4f298074416506705fc5b36a4d19ecd62fefa9a84f15a249dff074f`.
- Product Owner confirmed that curve-factor control from the Huawei tablet
  works after flashing. Other functions remain separately unverified.
