# Firmware release gate

This gate is mandatory before flashing an existing production device or
publishing a firmware update. A successful compiler build alone is not enough.

## Required checks

1. **Source and HMI parity**
   - The local HMI is the canonical source.
   - Regenerate `main/local_hmi.inc` from it.
   - Verify that the local preview, simulator and embedded firmware use the
     same HMI asset.

2. **Backend/API capacity**
   - Count every HTTP URI registered by the firmware.
   - Verify `httpd_config_t.max_uri_handlers` is greater than the route count.
   - Treat `no slots left for registering handler` as a release-blocking error.
   - Smoke-test `/`, `/api/state`, `/api/control` and `/ota`.

3. **Firmware and storage compatibility**
   - Verify chip type, flash size, partition table and active OTA slot.
   - Verify the application image fits the smallest app partition.
   - Never infer the flash offset from a repository default when the device
     partition table can be read directly.

4. **Safety and rollback**
   - Preserve NVS and the known-good application slot unless explicitly
     approved.
   - Keep a verified previous binary and record its hash.
   - Do not flash a production device until the user has accepted a physical
     test window and a rollback path is available.

5. **Verification after flashing**
   - Confirm boot from the intended partition.
   - Confirm Wi-Fi/MQTT and HTTP/API smoke tests.
   - Test physical relays, sensors and the stepper under controlled conditions.
   - Record planned, implemented and physically tested status separately.

## Incident prevention

The December 2026 incident demonstrated why this gate exists: the firmware
contained more URI routes than ESP-IDF's default handler table supported.
Several handlers silently failed to register, leaving the device reachable but
without state, control and OTA endpoints. The device was not bricked, but the
release was not production-safe until the handler capacity was corrected.
