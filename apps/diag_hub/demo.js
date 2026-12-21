'use strict';
/**
 * demo.js - simulated values for previewing Pulse Diagnostics on a bench/VM or with Demo data on.
 * Demo data never touches the car: no signal requests, no diagnostic requests, no persistence.
 */
const ECU_DEMO = [
    { addr: 0x12, dtcs: [{ code: '29EB00', status: 0x09 }, { code: 'CD9763', status: 0x08 }, { code: '021200', status: 0x08 }, { code: '02120D', status: 0x04 }] },
    { addr: 0x29, dtcs: [{ code: '480A12', status: 0x08 }] },
    { addr: 0x40, dtcs: [{ code: '8040B1', status: 0x04 }] },
    { addr: 0x60, dtcs: [{ code: 'E12C3B', status: 0x09 }] },
    { addr: 0x37, dtcs: [{ code: 'B7F500', status: 0x08 }] },
    { addr: 0x61, dtcs: [{ code: '03178A', status: 0x20 }] },
];

/** SGBD-варианты блоков для демо-режима (чтобы описания ошибок находились без запросов к авто). */
const DEMO_VARIANTS = { 0x12: 'D83BX7C0', 0x29: '', 0x40: '', 0x60: 'KOMB_G11', 0x37: 'RAM01', 0x61: 'ATM' };

const CC_DEMO = [
    { id: '12', name: 'Мало жидкости омывателя', colour: 'YELLOW', ecu: 0x40, reason: '1' },
    { id: '27', name: 'Проверьте давление в шинах', colour: 'YELLOW', ecu: 0x29, reason: '2' },
];

const CBS_DEMO = [
    { id: 0x01, name: 'Масло двигателя', way: '9 800 км', date: '09/2027', colour: 3 },
    { id: 0x02, name: 'Передние колодки', way: '24 000 км', date: '', colour: 3 },
    { id: 0x03, name: 'Тормозная жидкость', way: '', date: '03/2027', colour: 2 },
    { id: 0x11, name: 'Проверка авто', way: '18 400 км', date: '11/2027', colour: 3 },
];

function scan() {
    return {
        at: Date.now(), demo: true,
        ecus: ECU_DEMO.map((e) => ({ addr: e.addr, nrc: null, dtcs: e.dtcs.map((d) => ({ code: d.code, status: d.status })) })),
    };
}

function context(code) {
    const base = parseInt(code, 16) || 0x29EB00;
    return {
        at: Date.now(), demo: true, ids: [1, 2], snapshots: [
            { status: 0x09, record: 1, count: 1, did: 0x1700, data: [((base >> 8) & 0xFF), base & 0xFF, 0x0B, 0xB8, 0x01, 0xF4] },
            { status: 0x09, record: 2, count: 1, did: 0x1700, data: [((base >> 8) & 0xFF), base & 0xFF, 0x0C, 0x1C, 0x01, 0xF1] },
        ],
        extended: { status: 0x09, data: [0x01, 0x05, 0x02, 0x00, 0x2A, 0x10] },
        refused: {}, silent: [],
    };
}

class Demo {
    constructor() { this.t0 = Date.now(); }
    /** Fill a telemetry-like object with demo values. */
    tick(tel) {
        const t = (Date.now() - this.t0) / 1000;
        const wave = (a, b, p, off) => a + (b - a) * (0.5 + 0.5 * Math.sin(t / p + (off || 0)));
        const put = (k, v) => { tel.live[k] = v; tel.t[k] = Date.now(); };
        const now = Date.now();
        tel.lastCarAt = now;
        put('rpm', Math.round(wave(820, 3100, 3.1)));
        put('speed', wave(18, 96, 4.2, 1));
        put('coolant', wave(86, 97, 22));
        put('oil', wave(91, 106, 26, 0.4));
        put('gearbox', wave(78, 88, 30, 0.8));
        put('batteryPct', wave(74, 84, 35));
        put('boost', wave(0.05, 0.95, 2.6, 0.2));
        put('torque', wave(110, 360, 2.8, 0.5));
        put('powerPct', wave(12, 58, 2.8, 0.5));
        put('gLong', wave(-0.18, 0.26, 2.3));
        put('gLat', wave(-0.32, 0.32, 4.7, 0.6));
        put('yaw', wave(-12, 12, 4.7, 0.6));
        put('roll', wave(-3.2, 3.2, 6.1, 0.2));
        put('pitch', wave(-2.1, 2.1, 7.3, 0.5));
        put('pedal', wave(8, 62, 2.8, 0.5));
        put('steer', wave(-70, 70, 5.1, 0.3));
        put('gear', 'D' + (3 + Math.floor(wave(0, 2.99, 3.1))));
        put('engineState', 'running');
        put('handbrake', 'released');
        put('fuelL', 38.4);
        put('range', 512);
        put('odo', 68420);
        put('ambient', 14.5);
        put('oilLevel', 'OK');
        put('pFL', 2.32); put('pFR', 2.35); put('pRL', 2.45); put('pRR', 2.44);
        put('ptFL', 2.3); put('ptFR', 2.3); put('ptRL', 2.5); put('ptRR', 2.5);
        put('tFL', 31); put('tFR', 33); put('tRL', 29); put('tRR', 30);
        tel.demo = true;
        // histories
        const add = (id, v) => {
            const h = tel.hist[id]; if (!h) return;
            const last = h.length ? h[h.length - 1] : null;
            if (!last || now - last.t >= 500) {
                h.push({ t: now, v });
                while (h.length && now - h[0].t > 300000) h.shift();
                if (h.length > 620) h.splice(0, h.length - 620);
            }
        };
        add('rpm', tel.live.rpm); add('speed', tel.live.speed); add('coolant', tel.live.coolant); add('oil', tel.live.oil);
        add('batteryPct', tel.live.batteryPct); add('boost', tel.live.boost); add('torque', tel.live.torque); add('powerPct', tel.live.powerPct);
        add('gLong', tel.live.gLong); add('gLat', tel.live.gLat); add('yaw', tel.live.yaw); add('pedal', tel.live.pedal); add('steer', tel.live.steer);
    }
}

module.exports = { Demo, ECU_DEMO, DEMO_VARIANTS, CC_DEMO, CBS_DEMO, scan, context };
