# HMI/API latency root-cause audit

## Deep audit: missing process values (2026-12-06)

Status: **FAILED** for the current HMI integration; no device change or flash was performed.

The production controller still returns the process values from `/api/state`:

- `limit`
- `valve_percent`
- `outgoing`
- `returning`

The removal of the HAN/oil/history proxy routes did not remove these fields. The live device also still contains the corresponding SVG elements: `limit-switch-indicator`, `valve-position`, `supply-temperature`, and `return-temperature`.

The actual regression is in the HMI refresh chain. `main/web.c` defines the legacy process-diagram updater `update()`, but the call and interval are disabled. `main/local_hmi.inc` starts its own `sync()` loop, yet that loop updates the local control cards and does not write the process-diagram fields above. Consequently the API has valid values while the visible process diagram remains stale or shows dashes.

A separate performance issue remains: `sync()` has no in-flight guard or timeout. Multiple refreshes can overlap and queue on the ESP HTTP server's limited socket pool. This explains the intermittent slowness, but it is not the reason the four process values disappear from the diagram.

Required fix before another firmware build:

1. Make one refresh path responsible for the complete HMI, including the process diagram.
2. Restore the process-diagram field updates (`boiler-temperature`, `supply-temperature`, `return-temperature`, `delta-temperature`, `valve-position`, `valve-position-bar`, source states, and `limit-switch-indicator`).
3. Add an in-flight guard and request timeout to that single poller.
4. Test API fields and visible DOM fields locally, then build and audit before any flash.

## Fix applied in source (2026-12-06)

The source was corrected without touching the physical controller:

- `main/local_hmi.inc` now updates the process diagram from the same state response as the control HMI.
- Restored updates for boiler, supply, return, ΔT, valve position, valve bar, source states and LS01.
- Added an in-flight guard so a second state request is not started while the previous one is active.
- Added a 2.5-second `AbortController` timeout and cleanup in `finally`.

Validation:

- HMI JavaScript syntax: **PASSED**
- `ninja -C build app`: **PASSED**
- `git diff --check`: **PASSED**
- Binary size: `0xdfa20` bytes; app partition free space: `0x105e0` bytes (~7%).
- SHA-256: `831e254bc5048807850392c43bc4726a8b9a67e892eae7b225629dce1d225ef9`

Physical flash and production verification: **NOT RUN**.

Date: 2026-12-06  
Scope: production controller after `api-socket-fix` firmware update  
Method: read-only endpoint timing, source inspection and concurrent request test

## Result

`FAILED`: the HMI can still become slow when an upstream proxy request is
slow. The application-state endpoint itself is fast when no blocking proxy
request is active.

## Measured evidence

Measurements were made from the Docker server through the controller's IoT
route at `10.0.1.56`.

### State endpoint without a long proxy request

- `/api/state`: approximately `0.03–0.2 s` in repeated requests
- first request after idle: approximately `1.08 s`
- HTTP result: `200`

### Concurrent HAN and state request

The test started `/api/han`, waited one second, and then requested
`/api/state`:

- `/api/han`: `502` after `17.09 s`
- `/api/state`: `200` after `10.86 s`

This is direct evidence that a slow proxy request delays an unrelated state
request.

### Upstream comparison

In a separate read-only sample:

- HAN upstream `10.0.1.78/api/status`: `200` in `0.055 s`
- oil upstream `192.168.2.115/api/status`: `200` in `0.101 s`
- history upstream `192.168.2.140:8080/api/history?hours=24`: `200` in `3.128 s`

The upstream services are therefore intermittently slow or unavailable, but
the firmware makes their latency visible to every other HTTP request.

## Source finding

`main/web.c` implements `/api/han`, `/api/oil`, history and price-history as
synchronous HTTP proxy handlers. They call `esp_http_client_open()` and read
the complete upstream response inside the ESP HTTP request handler.

The current timeouts are:

- optional HAN/oil/history proxy: `5000 ms`
- history proxy: `15000 ms`

The server has `max_open_sockets=6`, but this only increases the number of
connections. It does not make the synchronous upstream work non-blocking.
The current HMI also requests `/api/state` every 3 seconds, HAN every 15
seconds and oil every 60 seconds.

## Root cause

Primary root cause: synchronous upstream proxy work runs in the ESP HTTP
server path. A slow HAN, oil or history backend can occupy the server and
delay `/api/state`, so the browser appears to lose all live values.

Contributing factors:

- upstream services can occasionally exceed the proxy timeout;
- history responses are relatively large;
- increasing socket count from 3 to 6 reduces connection rejection but does
  not remove handler blocking;
- the HMI's independent polling makes overlap possible even with the current
  in-flight guards.

## Safety and release status

- No source change was made during this audit.
- No additional flash or OTA operation was performed.
- The controller remained reachable and returned HTTP `200` for `/` and
  `/api/state` after the test.
- This is a HIGH performance/availability issue for the HMI, not evidence of
  a flash-space or boot failure.

## Recommended correction

1. Keep `/api/state` local and non-blocking from the user's perspective.
2. Move HAN/oil/history acquisition out of the request handler into a cached
   background task, or have the central dashboard proxy those services instead
   of the ESP device.
3. Make `/api/han`, `/api/oil` and history return the last known cached value
   immediately, with freshness and upstream status fields.
4. Apply short upstream timeouts and prevent duplicate refreshes.
5. Add a regression test that runs a deliberately slow upstream request while
   measuring `/api/state`; state latency must remain below the agreed limit.

The least risky production fix is central caching/proxying outside the ESP.
If the data must be served by the device itself, firmware needs a bounded
background-fetch/cache design and a separate design review before flashing.
