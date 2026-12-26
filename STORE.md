# Installing M Vitals, Pulse Diagnostics and BMW-MGU through MGU Store

This repository is a source for [MGU Store](https://github.com/robertnisipeanu/mgu-store):
an app store for BMW iDrive 7 / iDrive 8 head units. The `apps/*` catalog source publishes:

| id | kind | what |
|---|---|---|
| `car_vitals` | app | M Vitals 2.28.8 |
| `diag_hub` | app | Pulse Диагностика 1.3.7 — диагностика в стиле BMW M, только чтение, русский интерфейс, виджет главного экрана (чёрный BMW M, Л.С./Н/м, плавный цвет температур); надёжные датчики: заряд АКБ, ОЖ/масло ДВС/АКПП, момент и обороты |
| `bmw_mgu` | app | BMW-MGU 0.1.2, instruments, temperature history and manual DME fault reading |
| `bmw_mgu_redline` | app | BMW-MGU Redline 0.1.0, rev counter, shift cues and shift history on the central display |
| `bmw_mgu_live_data` | app | BMW-MGU Live Data 0.1.0, configurable instruments and trip history |
| `bmw_mgu_navigation` | app | BMW-MGU Навигация (демо) 0.1.0, fictional map and simulated routes |
| `bmw_mgu_hud_pro` | app | BMW-MGU HUD Pro 0.1.1, experimental CarPlay maneuver display on the center screen |
| `bmw_mgu_service_log` | app | BMW-MGU Service / Drive Log 0.1.0, local service and trip records |
| `bmw_mgu_winter_health` | app | BMW-MGU Winter / Health 0.1.0, temperatures, charge and tyre display |
| `idrive7-renderd` | tool | GPU renderer (community `mgu-renderd`), `mguProvides: renderer` |
| `mgu-inputgate` | tool | controller gate, `needs: renderer` |
| `parking-cam` | tool | Parking Cam 0.1.0, the car's camera in the instrument cluster while its parking / 360 view is open (iDrive 7; needs Turn View, Cluster renderer and Waze on cluster) |

`car_vitals` requires `idrive7-renderd >= 2.1.18` and `mgu-inputgate >= 1.1.0`.
`idrive7-renderd` requires `mgu-deploy >= 0.6.1`, which comes from the Store's built-in source.
`parking-cam` requires `iteriodev-turnview >= 0.11.1` (source `IterioDev/car-apps`, channel **Tags**),
`cluster-render >= 0.5.10` (source `robertnisipeanu/idrive-apps`) and `mgu-deploy >= 0.7.5`.

## 1. GitHub source (repo tree)

This is the simplest way: the Store builds the app from source on the head unit.

1. Push this repository to GitHub.
2. In the Store open **Sources → Add source** and enter `owner/repo` (or the GitHub URL).
   Choose **Branch**, then the branch that holds this repository.
3. If this source is already set to the `main` branch, refresh the existing source.
4. Choose **M Vitals**, **BMW-MGU**, **BMW-MGU Redline** or **BMW-MGU Live Data** and select
   **Install**. The Store resolves missing dependencies first. Select the BMW-MGU app's own
   **Uninstall** action to remove it. The renderer and controller gate are shared.

**Pulse Диагностика** (`diag_hub`) is installed the same way from the Branch source. It is a read-only Russian-language diagnostic console (fault scan of all units, live sensors, 12 V battery, thermals, tyres on a top-view car, service items and g-force telemetry). It has no write, reset or clear path; the static read-only audit and bench test run with `python kit/tools/audit_diag_hub.py` and `node kit/tools/test_diag_hub.js`. See [apps/diag_hub/README.md](apps/diag_hub/README.md) and [docs/SECURITY_AUDIT.md](docs/SECURITY_AUDIT.md). An offline package check is `python kit/tools/build.py --preview-only diag_hub`.

The **BMW-MGU Навигация (демо)** entry works the same way. It uses a fictional map,
does not require network access, and leaves BMW navigation untouched. See the
[navigation notes](bmw-mgu/NAVIGATION.md) for the simulator and Yandex licensing.

The **HUD Pro**, **Service / Drive Log** and **Winter / Health** entries are built the
same way from the branch. HUD Pro reads the closest maneuver and its distance on the
center screen when iDrive exposes an active CarPlay route with fresh metadata. It
has a separate demo mode for lanes and traffic. For a first check while parked,
start a route in CarPlay and then open HUD Pro. A message on the screen distinguishes
an unavailable interface, an inactive route and missing maneuver data. The app ID
is the same for updating from 0.1.0. Service keeps its journal on the unit and
requires a fresh zero-speed reading to request DME faults. Winter shows unavailable
signals as dashes and has a separate demo mode.

For an offline package check of these apps, run
`python kit/tools/build_bmw_mgu_id7.py bmw_mgu_hud_pro --no-sdk`. Substitute
`bmw_mgu_service_log` or `bmw_mgu_winter_health` for the other entries.

The BMW-MGU entries are separate iDrive 7 apps in the Branch catalog. BMW-MGU includes a
manual read of DME faults that requires a fresh zero-speed reading. Redline is for the
central display. Live Data opens with automatic control-unit scanning off and uses the
standard signal definitions and read-only information available to the app. Russian
labels are used where the locale has a translation.

BMW-MGU, Redline and Live Data use code from
[iDrive7 Apps at cf4f92f](https://github.com/cauliflowermossgrape/idrive7-apps/tree/cf4f92ffae699eb02e081f9395b14ee06e4aedef).
The app directories include the upstream license. For a local packaging check, run
`python kit/tools/build_bmw_mgu.py bmw_mgu --no-sdk`. Substitute `bmw_mgu_redline` or
`bmw_mgu_live_data` to check the other entries. This checks packaging without the SDK.
The Store uses the installed unit's SDK for its Branch build.

The Store needs **Python** (`mgu-python`) for source builds. The build runs as an
unprivileged user with no network and without the repository containing BMW's `oap-sdk`:
the Store generates `oap-sdk` from a stock donor app on the head unit and puts it in the
`sdk` folder named in `mgu-repo.json`. `mgu-repo.json` lists every path the build reads
(`shared`), so a public repository downloads only those files for an app build.

On iDrive 8, app installs and removals take effect at the next head-unit restart. Tools
that need a restart are shown as restart-pending.

> If the same app id is already installed from another source (for example the default
> `cauliflowermossgrape/idrive7-apps` source), the Store installs this source's build beside
> it as `car_vitals2` (and so on). Remove the other copy first if you want the usual id.

## 2. Catalog / USB / HTTPS

The existing catalog publishing script builds M Vitals and Pulse Диагностика from `apps/*`. The BMW-MGU
entries use the GitHub Branch source described above.

For the `apps/*` catalog, build the Store's **catalog** layout:

```sh
python3 kit/tools/store_publish.py publish --out dist/store
```

The folder `dist/store/` then contains:

```
catalog.json
car_vitals@2.28.8.tgz
car_vitals.png
diag_hub@1.3.4.tgz
diag_hub.png
idrive7-renderd@2.1.19.tgz
mgu-inputgate@1.2.2.tgz
parking-cam@0.1.0.tgz
```

- The app is built with `kit/tools/build.py --no-sdk`. The package contains no
  `node_modules/oap-sdk`; the Store generates it on the unit from a donor.
- `package.json` carries `mguHmi`, `requires` (and `mguInternet` if an app sets it), so the
  Store knows the app's dependencies and head-unit compatibility.
- Each tool kit has `component.json` at its root and `files/`, `units/`, `dropins/`; file
  sha256 values are written into the packed `component.json`.
- `catalog.json` is schema 2, with each artifact's size and sha256 and the app icon's sha256.

Use the folder in one of these ways:

- **USB stick:** copy `dist/store` to the stick as `mgu-repo/m-vitals/` (the Store reads a
  stick folder holding `catalog.json`), or run
  `node mgu-install.js usb-repo <stick> <path-to>/dist/store`.
- **HTTPS:** upload the contents of `dist/store` to an HTTPS host and add the URL of
  `catalog.json` in **Sources → Add source**. With the default relative artifact URLs the
  catalog and the packages must be in the same folder.
- **GitHub `catalog` release:** create a release tagged `catalog` and attach `catalog.json`,
  the `.tgz` files and the app icons (`car_vitals.png`, `diag_hub.png`) as assets. A GitHub source added on **Releases**
  reads that release. (If the repository has releases and you add it on **Releases**, the
  Store uses the catalog layout; add it on **Branch** to use the repo tree above.)
- **Another HTTPS base:** if the artifacts live elsewhere, pass
  `--base-url https://example.org/mgu/m-vitals/` to `store_publish.py`.

The Store still needs its own tools and sources; `dist/store` adds M Vitals, Pulse Диагностика,
the renderer and the controller gate. `mgu-deploy` is resolved from the built-in MGU Store
source as a requirement of `idrive7-renderd`.

## Checks

```sh
python3 kit/tools/store_publish.py check
```

checks `mgu-repo.json`, `app.json`, every `component.json`, referenced files, units,
drop-ins, capabilities, local version requirements and the `shared` paths. It also refuses
an `oap-sdk` folder in the repository. Run it before publishing.

Other commands:

```sh
python3 kit/tools/store_publish.py publish --out dist/store --skip-build   # reuse dist/<id>@<version>.tgz
python3 kit/tools/store_publish.py pack-tool kit/renderd/prebuilt --out dist/store
```

`--skip-build` only accepts an app package that already has no `node_modules/oap-sdk`.
Build it with `python3 kit/tools/build.py --no-sdk car_vitals`.

## SDK and local builds

BMW's `oap-sdk` is not redistributable and is not in this repository. For the legacy
`deploy` installer (not used by the Store), extract it from your own head unit:

```sh
node kit/tools/extract_sdk.js <path/to/app.js> oap-sdk
python3 kit/tools/build.py car_vitals
```

Do not commit `oap-sdk/`. Store source builds get the SDK from the Store's donor; catalog
packages are built with `--no-sdk`.

## Versioning and metadata

- Bump `version` in `apps/car_vitals/app.json` or `apps/diag_hub/app.json` before publishing
  changed app files, and in the tool's `component.json` before publishing changed tool files.
- `mguHmi: ["ID7", "ID8"]` is on all catalog components.
- `idrive7-renderd` declares `mguProvides: "renderer"` in `component.json` and `provides` in
  `mgu-repo.json`; `mgu-inputgate` declares `needs: ["renderer"]` (and `mguNeeds` in the
  catalog).
- `mgu-repo.json` `apps.build.shared` lists every file or folder `build.py` reads, including
  `kit/tools/make_icon.js` (for apps without an `icon.png`).
