# BMW Webasto Monitor (experimental preview) 0.1.0

An independent iDrive 7 read-only display, tested offline. First tests are intended for a parked vehicle only. The demo has an animated illustrative coolant circuit, pump, valve and thermal stages. Every demo value is simulated; the hypothetical engine branch does not establish that the real vehicle supports it.

BMW mode subscribes to three existing read-only signals (engine coolant, battery SOC, exterior temperature). The heater, valve, pump, flow, voltage and block reason are unknown until their actual data interface and meaning have been verified. This is not a heater controller; it cannot start or command the heater or valves. No diagnostics writes, coding, ECU commands or reset functions.

MGU Store Branch source builds from the head unit's donor SDK following the existing repository's documented branch packaging procedure. This repo does not contain BMW SDK binaries. The `--no-sdk` package is a laboratory package, not standalone installable. Actual installation and live signal compatibility are not proven by the simulator.

Offline verification: `python3 kit/tools/build_bmw_mgu_heater.py bmw_mgu_heater_monitor --no-sdk` then `node bmw-mgu/preview/heater-monitor-smoke.cjs`. Use MGU Store's independent uninstall action if the native app is later installed on a supported test unit. Do not remove shared renderer/inputgate.
