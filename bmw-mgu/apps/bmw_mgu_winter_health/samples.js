'use strict';

const NAMES = ['FL', 'FR', 'RL', 'RR'];
const pressureScale = { BAR: 0.1, KPA: 0.001, PSI: 0.1 / 14.5038 };
const maxAge = 22000;
const demo = {
    outside: -17, coolant: 66, oil: 54, battery: 12.4, soc: 81,
    fl: 2.35, fr: 2.37, rl: 2.51, rr: 2.48, tfl: -3, tfr: -4, trl: -5, trr: -4
};

function linear(value, factor, offset, min, max) {
    if (!Number.isInteger(value) || value < 0 || value === 255) return null;
    const converted = value * factor + offset;
    return converted >= min && converted <= max ? converted : null;
}

function samples(now) {
    const values = {};
    let unit;
    const put = (name, value) => { values[name] = { value, at: now() }; };
    const handlers = {
        engine(v) {
            put('coolant', linear(v && v.temperatureEngineDrive, 1, -48, -48, 180));
            put('oil', linear(v && v.temperatureEngineOilDrive, 1, -48, -48, 200));
        },
        outside(v) { put('outside', linear(v && v.temperatureExterior, 0.5, -40, -40, 70)); },
        battery(v) {
            const soc = v && v.conditionBatteryChargingCondition;
            put('soc', Number.isInteger(soc) && soc >= 0 && soc <= 100 ? soc : null);
        },
        unit(v) {
            const input = v && v.unitOfMeasurementAirPressure;
            const next = { 1: 'BAR', 2: 'KPA', 3: 'PSI', BAR: 'BAR', KPA: 'KPA', PSI: 'PSI' }[input];
            if (next !== unit) {
                unit = next;
                NAMES.forEach(wheel => put(wheel.toLowerCase(), null));
            }
        },
        pressure(v) {
            const factor = pressureScale[unit];
            NAMES.forEach(wheel => {
                const raw = v && v['actualValuePressureTyre' + wheel + 'H'];
                const bar = Number.isInteger(raw) && raw >= 0 && raw < 65532 && factor ? raw * factor : null;
                put(wheel.toLowerCase(), bar !== null && bar >= 0 && bar <= 8 ? bar : null);
            });
        },
        tyreTemp(v) {
            NAMES.forEach(wheel => {
                const raw = v && v['actualValueTemperatureTyre' + wheel + 'H'];
                put('t' + wheel.toLowerCase(), linear(raw, 1, -40, -40, 150));
            });
        }
    };
    return {
        handlers,
        live(name) {
            const s = values[name], at = now();
            return s && s.at <= at && at - s.at <= maxAge ? s.value : null;
        }
    };
}

module.exports = { samples, demo };
