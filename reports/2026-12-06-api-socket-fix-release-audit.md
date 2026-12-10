# API socket fix firmware release audit

Date: 2026-12-06
Status: NOT FLASHED. This audit covers the new API-socket-fix build only.
The earlier HMI-parity firmware was already flashed to the production
controller. The project state records that device as a 4 MiB target with an
`ota_1` application slot. The connected USB unit is a separate,
hardware-identical test unit.

## Passed

- Target image is a valid ESP32 application image.
- Application image checksum and validation hash are valid.
- Application size is `0xe2eb0` bytes; the current build's smallest app
  partition is `0xf0000` bytes, leaving `0xd150` bytes.
- The application-only image is not a full-flash image and must be used only
  through the device OTA page or the verified application offset for the
  target's actual partition table.
- The firmware registers 13 HTTP URI handlers while `max_uri_handlers` is 32.
- OTA code selects the next update partition, checks the image size, finishes
  the image, and sets the new boot partition only after a successful update.
- The new HMI poller has an in-flight guard and a 2.5-second state timeout.
- Legacy duplicate state/dashboard pollers were disabled.
- HAN polling was reduced to 15 seconds and protected against overlap.
- `git diff --check`: PASSED.
- ESP-IDF/Ninja build: PASSED.

## Blocking discrepancy

The generated build configuration currently contains:

- `CONFIG_ESPTOOLPY_FLASHSIZE="2MB"`
- custom `partitions_2mb_recovery.csv`
- `factory` and `ota_0` application partitions, each `0xf0000` bytes

The current generated build configuration still contains a 2 MB recovery
partition definition, while the production device is documented separately as
the previously verified 4 MiB / `ota_1` layout. This is a build-configuration
consistency issue, not evidence that the production device lacks space. The
new image must use the verified production OTA workflow (or the explicitly
recorded production application offset), not the USB test unit's layout.

## USB test unit read-only result

- Port: `COM3`
- Chip: `ESP32-D0WD-V3`, revision `3.1`
- Crystal: `40 MHz`
- Flash: `4 MB`
- MAC: `b4:bf:e9:14:b0:74`
- Partition table read from flash at `0x8000`:
  - `nvs` at `0x9000`, `24 KiB`
  - `phy_init` at `0xf000`, `4 KiB`
  - `factory` at `0x10000`, `1 MiB`
  - no OTA partitions

This MAC is different from the known network controller, so the USB unit is a
hardware-identical test unit, not proof of the production unit's partition
layout.

## Flash decision

Do not flash this image to the production controller until the new build is
approved and the physical test window is accepted. Do not use it as a
full-flash image at offset `0x0`. For the production controller, use the
verified OTA workflow and retain the known-good previous image for rollback.
The USB unit is a separate test device with no OTA slot; any serial test on it
would target its own `factory` offset `0x10000` and is unrelated to the
production update path.

Application SHA-256:

`94894f67e35e90b246e3f7ab02de9c63a184c1f9af15864be54bf481185516f5`
