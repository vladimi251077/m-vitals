# BMW-MGU HUD Pro 0.1.2 — evaluation candidate, 2026-12-21

## Evidence and scope
Owner observed a hidden demo state on the central display and separate third-party map mirroring on the windshield and cluster. Those are different output paths. No vehicle files, coding, stock HUD, warning layout or installed rendering services were changed.

* Explicit CarPlay and demo selection; no hidden state for the live cue. Help and reconnect actions. Separate source states for connection, missing interfaces, active route, wrong provider, absent/unreliable maneuver, read failure and stale data.
* Still uses the documented read-only CarPlayManager, Guidance and GuidanceEventList interfaces from 0.1.1. The source must confirm active CarPlay, and cue TTL is 3 seconds. Unknown or invalid events are not painted as a guessed turn or traffic.
* Central-display rendering uses an independent arrow, distance and optionally street; never a screenshot.
* hud-projection-model.js is a separate, offline transparent 800x480 SVG renderer. No vehicle transport is connected. Optional lane and congestion primitives require explicit verified data; absent values don't produce graphics. The sample/demo is labeled. Real CarPlay lane/congestion inputs are not implemented or assumed.
* Physical windshield and panel output remain unverified. Community cluster-render documents an experimental HUD target and issue [#142](https://github.com/robertnisipeanu/idrive-apps/issues/142) reports an adverse stock HUD layout change on another vehicle. Do not install/activate a projection backend before an isolated compatibility test confirms stock speed, warnings, cruise control, and immediate layer clearing. No copying or modification of BMW binaries.

## Build and tests on Windows laptop
Base: ad71047aaa039db614dbe74d427048b3e7f2a7d7. No Codex task run.
`python -B kit/tools/build_bmw_mgu_id7.py bmw_mgu_hud_pro --no-sdk`
`node bmw-mgu/preview/hud-carplay-smoke.cjs <checkout> <checkout>/dist/bmw_mgu_hud_pro <qa>`

Passed: CarPlay ownership/read-only transport, TTL, invalid data, route change/closing, field availability; transparent renderer, invalid input and escaped text; built iDrive screen with a mocked route, route stop and independent demo. Test uses simulated data, not a connected Yandex session.
TGZ SHA-256 observed: 97d470612926dc1541db375a747be4c0366b0e7a9c0612cc26724ae60b346dbd. This is a no-SDK test artifact, not an on-car installation package.

## Next on-car test (parked only)
After separately approving the evaluation version, open a real route in Yandex through CarPlay, select CarPlay inside HUD Pro, and capture the exact displayed status. Repeat with Apple Maps to distinguish unsupported provider metadata from unavailable MGU services. If neither source yields reliable events, do not fake a maneuver by reading nearby map pixels. Keep existing stock HUD and warning functions. The new transparent renderer does not fix a separate map-mirroring app.
