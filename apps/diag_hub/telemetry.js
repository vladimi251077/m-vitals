'use strict';
/**
 * telemetry.js - subscribes to the car's read-only SOME/IP broadcasts and turns them into the
 * dashboard values. Nothing here asks a control unit anything: these are signals the car sends
 * the head unit anyway. The only outgoing car traffic is in link.js (diagnostic reads).
 */
const M = require('./model');

const CDS = 'de.bmw.infotainment.vehicle.CDS';
const CDS2 = 'de.bmw.infotainment.vehicle.CDS2';
const V2 = 'de.bmw.infotainment.vehicle.Vehicle2';
const FES = 'de.bmw.infotainment.drivingexcitement.FES';
const VEH = 'de.bmw.infotainment.vehicle.Vehicle';
const KOMBI = 'de.bmw.infotainment.KombiIF';
const ENV = 'de.bmw.infrastructure.EnvironmentalInformation';
const TPMS = 'de.bmw.infotainment.vehicle.TPMS';
const VI = 'de.bmw.infrastructure.VehicleInformation';
const BASIC = 'de.bmw.infrastructure.analytics.BasicDataSet';
const STEER = 'de.bmw.chassis.SteeringAngle';
const PEDAL = 'de.bmw.powertrain.AcceleratorPedal';
const CC_MASTER = 'de.bmw.infotainment.checkcontrol.CheckControlMaster';
const KOMBI2 = 'de.bmw.infotainment.KombiInterface_2';

/* ---------- формулы датчиков (единая точка правки, если живая проверка выявит другие offset/источник) ----------
 * CDS.statusEngineTemperature: temperatureEngineDrive / temperatureEngineOilDrive = °C + 48, 255 = нет значения;
 *   масло ДВС в CDS идёт с тем же offset −48 (lim −40..170 °C); при подтверждении иного источника/формулы — менять здесь.
 * CDS.statusBattery2: conditionBatteryChargingCondition = 0..100 % (0 — валидный 0 %, 255/null = нет значения).
 * CDS.statusEngineSpeed2: actualValueRPMEngineCrankshaft × 0.25 (65535 = нет значения), 0..12000 об/мин.
 * FES.statusActualValueTorque2: actualValueTorqueCrankshaft × 0.5 − 1023.5 (4095 = нет значения), отрицательный → 0.
 * BasicDataSet: valueTemperatureTransmissionOil = °C + 48 (255 = нет значения); на этой G05 сервиса нет,
 *   резерв — EGS 0x18 DID 6000/DA12 в main.js (константа GEARBOX_DIDS). */
const CDS_COOLANT = Object.freeze({ k: 1, o: -48, bad: [255], lim: [-40, 160] });
const CDS_OIL = Object.freeze({ k: 1, o: -48, bad: [255], lim: [-40, 170] });
const CDS_BATTERY = Object.freeze({ lim: [0, 100] });
const CDS_RPM = Object.freeze({ k: 0.25, bad: [65535], lim: [0, 12000] });
const FES_TORQUE = Object.freeze({ k: 0.5, o: -1023.5, max: 4095, lim: [-2000, 2000] });
const BASIC_GEARBOX = Object.freeze({ k: 1, o: -48, bad: [255], lim: [-40, 160] });
/* Getter-поллинг SOME/IP (2000–3000 мс): машина шлёт поля «только при изменении», а getter возвращает текущее
 * значение, поэтому свежесть не зависит от паузы между уведомлениями. Это чтение поля SOME/IP, не UDS-трафик.
 * ENV.ExteriorTemperature getter'а не имеет — его не поллим. */
const POLL_MS = Object.freeze({ cds: 2500, fes: 2500, v2: 2500 });
/* Момент двигателя: медиана 3 + EMA (α = 0.5), чтобы одиночные выбросы/дребезг FES не дёргали Н·м и Л.С.
 * Первое значение проходит без изменений (без задержки), после паузы > 2 с фильтр сбрасывается на новый семпл;
 * реальные перепады (несколько семплов подряд) проходят полностью за 2–3 семпла. */
const TORQUE_MEDIAN = 3, TORQUE_EMA_ALPHA = 0.5, TORQUE_RESET_MS = 2000;
class TorqueFilter {
    constructor() { this.reset(); }
    reset() { this.last = []; this.ema = null; this.at = 0; }
    push(v, now) {
        if (typeof v !== 'number' || !isFinite(v)) return null;
        const t = now == null ? Date.now() : now;
        if (this.ema !== null && t - this.at > TORQUE_RESET_MS) this.reset();
        this.last.push(v); if (this.last.length > TORQUE_MEDIAN) this.last.shift();
        const s = this.last.slice().sort((a, b) => a - b), med = s[Math.floor((s.length - 1) / 2)];
        this.ema = this.ema === null ? med : this.ema + TORQUE_EMA_ALPHA * (med - this.ema);
        this.at = t;
        return this.ema;
    }
}

/** ids whose last five minutes are drawn as trends */
const HISTORY_IDS = ['rpm', 'speed', 'coolant', 'oil', 'batteryPct', 'boost', 'torque', 'powerPct', 'gLong', 'gLat', 'yaw', 'pedal', 'steer'];
const HISTORY_MS = 300000;
const MIN_STEP_MS = 500;

const GEAR_STAGE = { P: 'P', R: 'R', N: 'N', D: 'D', 1: 'P', 2: 'R', 3: 'N', 4: 'D' };
function gearOf(v) {
    const raw = v && v.statusActualGearDrive;
    const stage = GEAR_STAGE[v && v.statusActualStageDrive];
    let g = null;
    if (typeof raw === 'number') { if (raw >= 3 && raw <= 12) g = raw - 2; else if (raw === 1) return 'R'; else if (raw === 2) g = 0; }
    else if (/^G\d+$/.test(String(raw))) g = Number(String(raw).slice(1));
    if (!stage) return null;
    if (stage === 'D' && g) return 'D' + g;
    if (stage === 'D' && g === 0) return 'D';
    return stage;
}

class Telemetry {
    constructor(o) {
        this.signals = o.signals; this.log = o.log; this.settings = o.settings || { get() { return undefined; } };
        this.onUpdate = o.onUpdate || function () {};
        this.onCc = o.onCc || function () {};
        this.onCbs = o.onCbs || function () {};
        this.live = {};
        this.t = {};
        this.hist = {};
        HISTORY_IDS.forEach((k) => { this.hist[k] = []; });
        this.carUnits = { press: null, temp: null };
        this.ccBasic = null; this.ccNames = null; this.cc = [];
        this.cbs = [];
        this.cbsSba = null;
        this.subs = [];
        this.torqueFilter = new TorqueFilter();
        this.demo = false;
        this.lastCarAt = 0;
        this.realAt = 0;
        this.started = false;
    }

    put(id, val) {
        if (val === null || val === undefined || (typeof val === 'number' && !isFinite(val))) return;
        const now = Date.now();
        this.lastCarAt = now; this.realAt = now;
        this.live[id] = val;
        this.t[id] = now;
        const h = this.hist[id];
        if (h) {
            const last = h.length ? h[h.length - 1] : null;
            if (!last || now - last.t >= MIN_STEP_MS) {
                h.push({ t: now, v: val });
                while (h.length && now - h[0].t > HISTORY_MS) h.shift();
                if (h.length > 620) h.splice(0, h.length - 620);
            }
        }
        this.onUpdate(id);
    }

    get(id) { return this.live[id] === undefined ? null : this.live[id]; }
    age(id) { return this.t[id] ? Date.now() - this.t[id] : Infinity; }
    fresh(id, ms) { return this.t[id] !== undefined && Date.now() - this.t[id] <= (ms || 5000); }
    /** Forget a value the car itself marked invalid (255 = none), so it is not kept as fresh. */
    clear(id) {
        if (this.live[id] === undefined && this.t[id] === undefined) return;
        delete this.live[id]; delete this.t[id];
        this.onUpdate(id);
    }

    _handle(iface, handlers) { return handlers; }

    start() {
        if (this.started) return Promise.resolve(this);
        this.started = true;
        const sig = this.signals, log = this.log;
        const put = (id, v) => this.put(id, v);
        const sc = (d, raw) => M.scaled(raw, d);
        const safe = (name, fn) => (v) => { try { fn(v); } catch (e) { log.warn('signal ' + name + ': ' + e.message); } };
        const watches = [];
        const watch = (iface, handlers, opts) => {
            const wrapped = {};
            Object.keys(handlers).forEach((k) => { wrapped[k] = safe(iface.split('.').pop() + '.' + k, handlers[k]); });
            // an optional interface the unit lacks (no generated config / rejected watch) must not stop the others
            watches.push(Promise.resolve().then(() => sig.watch(iface, '1', wrapped, log, opts))
                .then((s) => { if (s) this.subs.push(s); return s; })
                .catch((e) => { log.warn('signals ' + iface + ': ' + (e && e.message || e)); return { iface, error: String(e) }; }));
        };

        watch(CDS, {
            statusEngineSpeed2: (v) => put('rpm', sc(CDS_RPM, v && v.actualValueRPMEngineCrankshaft)),
            statusEngineTemperature: (v) => {
                put('coolant', v ? sc(CDS_COOLANT, v.temperatureEngineDrive) : null);
                put('oil', v ? sc(CDS_OIL, v.temperatureEngineOilDrive) : null);
            },
            statusBattery2: (v) => {
                if (!v) return;
                // 0..100 %; 255 = none. M.scaled keeps null/undefined out (Number(null) would turn into 0 %).
                const pct = M.scaled(v.conditionBatteryChargingCondition, CDS_BATTERY);
                if (pct === null) this.clear('batteryPct'); else put('batteryPct', pct);
            },
            statusEngineStatus: (v) => {
                const x = v && v.statusEngineRunDrive;
                const run = x === 'MOTOR_LAEUFT' || x === 2 ? 'running' : x === 'MOTOR_STARTET' || x === 1 ? 'starting' : x === 'MOTOR_AUS' || x === 0 ? 'off' : null;
                put('engineState', run);
            },
            statusHandBrake: (v) => {
                const x = v && v.statusContactHandBrake;
                put('handbrake', x === 'HANDBREMSE_ANGEZOGEN' || x === 2 ? 'applied' : x === 'HANDBREMSE_GELOEST' || x === 1 ? 'released' : null);
            },
            datenFahrdynamiksensorErweitert: (v) => {
                put('roll', v ? sc({ k: 0.005, o: -163.84, bad: [65535], lim: [-400, 400] }, v.wankgeschwindigkeitSchwerpunkt) : null);
                put('pitch', v ? sc({ k: 0.005, o: -163.84, bad: [65535], lim: [-400, 400] }, v.nickgeschwindigkeitSchwerpunkt) : null);
            },
        }, { pollMs: POLL_MS.cds });

        watch(CDS2, {
            statusLongitudinalAccelerationMassCenter: (v) => put('gLong', v ? sc({ k: 0.002 / M.G0, o: -65 / M.G0, bad: [65535], lim: [-3, 3] }, v.longitudinalAccelerationCentreOfGravity) : null),
            statusLateralAccelerationMassCenter: (v) => put('gLat', v ? sc({ k: 0.002 / M.G0, o: -65 / M.G0, bad: [65535], lim: [-3, 3] }, v.lateralAccelerationCentreOfGravity) : null),
            statusYawVelocityVehicle: (v) => put('yaw', v ? sc({ k: 0.005, o: -163.84, bad: [65535], lim: [-400, 400] }, v.yawVelocityVehicle) : null),
        });

        watch(V2, {
            statusCarSpeed2: (v) => put('speed', sc({ k: 0.015625, bad: [65535], lim: [0, 400] }, v && v.speedVehicleCentreOfGravity)),
            statusOilDipstick2: (v) => {
                const x = v && v.fluidLevelEngineOilRelative, m = { MOTOROELSTAND_UNTER_MINIMUM: 'Ниже минимума', MOTOROELSTAND_AM_MINIMUM: 'На минимуме', MOTOROELSTAND_1_4: '1/4', MOTOROELSTAND_2_4: '2/4', MOTOROELSTAND_3_4: '3/4', MOTOROELSTAND_4_4: 'Максимум', MOTOROELSTAND_5_4: 'Выше максимума', MOTOROELSTAND_UEBERFUELLT: 'Перелив', MOTOROELSTAND_OK: 'ОК', SERVICEFUNKTION_AKTIV: 'Измеряется', 0: 'Ниже минимума', 1: 'На минимуме', 2: '1/4', 3: '2/4', 4: '3/4', 5: 'Максимум', 6: 'Выше максимума', 7: 'Перелив', 13: 'ОК', 14: 'Измеряется' };
                put('oilLevel', x !== undefined && x !== null && m[x] ? m[x] : null);
            },
        }, { pollMs: POLL_MS.v2 });

        watch(FES, {
            statusActualValueTorque2: (v) => {
                const tq = v ? sc(FES_TORQUE, v.actualValueTorqueCrankshaft) : null;
                // 4095 / вне диапазона: не затираем последнее хорошее значение (оно живёт до конца окна удержания)
                if (tq === null) return;
                put('torque', Math.max(0, this.torqueFilter.push(Math.max(0, tq), Date.now())));
            },
            statusVehicleDynamicEngine: (v) => {
                const p = v ? sc({ bad: [255], lim: [0, 100] }, v.displaySportEnginePower) : null;
                put('powerPct', p);
            },
            statusSwitchDriveDynamicSport2: (v) => {
                const raw = v && v.displayBoostPressure;
                const b = sc({ k: 0.01, bad: [255], lim: [-1, 4] }, raw);
                put('boost', b);
            },
        }, { pollMs: POLL_MS.fes });

        watch(VEH, {
            statusNewCurrentUnitsStatusExt: (v) => {
                const p = M.pressureUnitOf(v); if (p) this.carUnits.press = p;
                const t = M.tempUnitOf(v); if (t) this.carUnits.temp = t;
                else if (p === 'PSI') this.carUnits.temp = 'F';
            },
        });

        watch(KOMBI, {
            statusRangeTankStatus: (v) => {
                if (!v) return;
                const l = Number(v.fluidLevelFuelTank);
                put('fuelL', isFinite(l) && l >= 0 && l <= 120 ? l : null);
                const r = Number(v.range);
                put('range', isFinite(r) && r >= 0 && r < 4095 ? r : null);
                const odo = Number(v.mileageKilometre);
                put('odo', isFinite(odo) && odo >= 0 && odo < 16777215 ? odo : null);
            },
        }, { pollMs: 10000 });

        watch(ENV, {
            ExteriorTemperature: (v) => put('ambient', v ? sc({ k: 0.5, o: -40, bad: [255], lim: [-50, 60] }, v.temperatureExterior) : null),
        });

        // optional: most cars (including the G05 MGU here) have no BasicDataSet in their SOME/IP catalog;
        // gearbox oil then comes from the EGS 0x18 read in main.js (DID 6000, else DA12).
        watch(BASIC, {
            basicDataSet: (v) => {
                if (!v) return;
                const t = sc(BASIC_GEARBOX, v.valueTemperatureTransmissionOil);
                if (t === null) this.clear('gearbox'); else put('gearbox', t);
            },
        });

        watch(VI, {
            statusGearboxDrive: (v) => {
                const g = gearOf(v);
                if (g) { this.gearDirectAt = Date.now(); put('gear', g); }
            },
            DataPowerTrain2: (v) => {
                if (Date.now() - (this.gearDirectAt || 0) < 5000) return;
                const x = v && v.statusGearSelectionDrive;
                const n = typeof x === 'number' ? x : ({ N: 1, R: 2, P: 3, NP: 4 }[x] || (/^_\d$/.test(String(x)) ? 4 + Number(String(x).slice(1)) : 0));
                const text = n === 1 ? 'N' : n === 2 ? 'R' : n === 3 ? 'P' : n === 4 ? 'N/P' : (n >= 5 && n <= 13) ? 'D' + (n - 4) : null;
                if (text) put('gear', text);
            },
        });

        watch(STEER, {
            ActualSteeringAngleDriver: (v) => put('steer', v && v.actualValueSteeringAngleDriver != null ? M.scaled(v.actualValueSteeringAngleDriver, { s16: true, k: 0.04395, lim: [-900, 900] }) : null),
        });

        watch(PEDAL, {
            AngleAcceleratorPedal: (v) => put('pedal', v ? sc({ k: 0.025, lim: [-2, 102] }, v.actualValueAngleAcceleratorPedal) : null),
        });

        const tyres = (v, kind) => {
            if (!v) return;
            const names = { p: ['actualValuePressureTyreFLH', 'actualValuePressureTyreFRH', 'actualValuePressureTyreRLH', 'actualValuePressureTyreRRH'],
                t: ['actualValueTemperatureTyreFLH', 'actualValueTemperatureTyreFRH', 'actualValueTemperatureTyreRLH', 'actualValueTemperatureTyreRRH'],
                pt: ['targetPressureTyreFLH', 'targetPressureTyreFRH', 'targetPressureTyreRLH', 'targetPressureTyreRRH'] };
            const corners = ['FL', 'FR', 'RL', 'RR'];
            corners.forEach((c, i) => {
                const raw = v[names[kind][i]];
                if (kind === 'p' || kind === 'pt') put(kind + c, M.tyrePressureBar(raw, this.carUnits.press));
                else put(kind + c, M.tyreTempC(raw, this.carUnits.temp));
            });
        };
        watch(TPMS, {
            statusTyrePressure: (v) => tyres(v, 'p'),
            statusTyreTemperature: (v) => tyres(v, 't'),
            statusTargetTyrePressure: (v) => tyres(v, 'pt'),
        }, { pollMs: 10000 });

        watch(CC_MASTER, {
            basicList: (v) => { this.ccBasic = v; this.cc = M.checkControl(this.ccBasic, this.ccNames); this.onCc(this.cc); },
        });
        watch(KOMBI2, {
            ccList: (v) => { this.ccNames = v; this.cc = M.checkControl(this.ccBasic, this.ccNames); this.onCc(this.cc); },
            newCCMessage: (v) => { this.ccNames = v; this.cc = M.checkControl(this.ccBasic, this.ccNames); this.onCc(this.cc); },
            cbsDataServiceList: (v) => { this.cbs = M.parseCbs(v); this.onCbs(this.cbs); },
            cbsDataSBA: (v) => { this.cbsSba = v; this.onCbs(this.cbs); },
        }, { pollMs: 60000 });

        return Promise.all(watches).then((all) => {
            this.log.info('signals: ' + all.map((s) => (s && s.iface ? s.iface.split('.').pop() + (s.error ? '(err)' : '') : '?')).join(' '));
            return this;
        }).catch((e) => { this.log.warn('signals: ' + e.message); return this; });
    }

    stop() {
        const s = this.subs.splice(0);
        s.forEach((x) => { try { if (x.shutdown) Promise.resolve(x.shutdown()).catch(() => {}); } catch (e) { /* ignore */ } });
        this.started = false;
    }

    /** (Re)build the Check Control list after names or basics changed. */
    refreshCheckControl() { this.cc = M.checkControl(this.ccBasic, this.ccNames); this.onCc(this.cc); }
}

module.exports = { Telemetry, HISTORY_IDS, HISTORY_MS, MIN_STEP_MS, gearOf, TorqueFilter, POLL_MS, CDS_COOLANT, CDS_OIL, CDS_BATTERY, CDS_RPM, FES_TORQUE, BASIC_GEARBOX };
