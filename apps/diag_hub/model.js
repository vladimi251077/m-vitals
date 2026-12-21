'use strict';
/**
 * model.js - pure helpers for Pulse Diagnostics: scaling, ISO 14229 DTC status, Check Control,
 * service (CBS) text, context parsers and the read-only health index. No car access, no drawing.
 */
const G0 = 9.80665;

/* ---------- control unit names (Russian UI over kit/ecus.js addresses) ---------- */
const ECU_RU = {
    0x01: 'ACSM подушки безопасности', 0x06: 'ICAM камеры', 0x07: 'SME ВВ-АКБ', 0x08: 'SRR угловой радар',
    0x0D: 'HKFM багажник', 0x10: 'BDC шлюз', 0x12: 'DME двигатель', 0x13: 'DME 2', 0x14: 'OBC зарядное устройство',
    0x18: 'EGS КПП', 0x1D: 'TFM топливный бак', 0x20: 'SRR угловой радар', 0x21: 'FRR передний радар',
    0x23: 'SAS датчики ассистентов', 0x28: 'SRR угловой радар', 0x29: 'DSC тормоза', 0x2A: 'SRR угловой радар',
    0x2C: 'USS парковочные сенсоры', 0x30: 'EPS рулевое управление', 0x37: 'RAM аудио', 0x38: 'VTG xDrive',
    0x39: 'DSC усилитель тормозов', 0x3A: 'EME электромотор', 0x40: 'BDC кузов', 0x43: 'FLM фара',
    0x44: 'FLM фара', 0x45: 'DCS камера водителя', 0x56: 'FZD потолок', 0x5D: 'KAFAS камера',
    0x5E: 'GWS селектор передач', 0x60: 'KOMBI приборная панель', 0x61: 'ATM телематика', 0x63: 'Головное устройство',
    0x64: 'PDC парковка', 0x67: 'ZBE контроллер', 0x6D: 'SM блок сидений', 0x76: 'VDP амортизаторы',
    0x78: 'IHKA климат',
};

/* ---------- numbers / units ---------- */
const isNum = (x) => typeof x === 'number' && isFinite(x);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const hex = (n, w) => (Number(n) >>> 0).toString(16).toUpperCase().padStart(w || 2, '0');
const fmt = (v, d) => (isNum(v) ? v.toFixed(d == null ? 0 : d) : '--');
const pad2 = (n) => String(n).padStart(2, '0');

/** raw * k + o if it is a plausible value, else null. */
function scaled(raw, def) {
    if (typeof raw === 'string' && /^-?\d+$/.test(raw)) raw = Number(raw);
    if (!isNum(raw)) return null;
    if (def.bad && def.bad.indexOf(raw) >= 0) return null;
    if (def.max != null && raw >= def.max) return null;
    if (def.s16 && raw >= 32768) raw -= 65536;
    const v = raw * (def.k == null ? 1 : def.k) + (def.o || 0);
    if (def.lim && (v < def.lim[0] || v > def.lim[1])) return null;
    return v;
}

/** 0.1-unit tyre pressure in the car's unit -> bar. */
function tyrePressureBar(raw, carPressUnit) {
    if (!isNum(raw) || raw >= 65532) return null;
    const v = raw * 0.1;
    if (carPressUnit === 'PSI') return v / 14.5038;
    if (carPressUnit === 'KPA') return v / 100;
    if (carPressUnit === 'BAR') return v;
    // unknown: the ranges do not overlap
    if (v >= 0.5 && v <= 6) return v;
    if (v >= 7 && v < 60) return v / 14.5038;
    if (v >= 60 && v <= 600) return v / 100;
    return null;
}
function tyreTempC(raw, carTempUnit) {
    if (!isNum(raw) || raw === 65535) return null;
    const v = raw - 40;
    const f = carTempUnit === 'F' || (!carTempUnit && false);
    const c = f ? (v - 32) * 5 / 9 : v;
    return c >= -40 && c <= 150 ? c : null;
}
function pressureUnitOf(v) {
    const x = v && v.unitOfMeasurementAirPressure;
    if (x === 1 || x === 'BAR') return 'BAR';
    if (x === 2 || x === 'KPA') return 'KPA';
    if (x === 3 || x === 'PSI') return 'PSI';
    return null;
}
function tempUnitOf(v) {
    const x = v && v.unitOfMeasurementTemperature;
    if (x === 1 || x === 'CELSIUS' || x === 'C') return 'C';
    if (x === 2 || x === 'FAHRENHEIT' || x === 'F') return 'F';
    return null;
}

/* ---------- units for display ---------- */
function displayUnits(metric) {
    return metric
        ? { speed: (v) => v, speedU: 'км/ч', temp: (v) => v, tempU: '\u00b0C', press: (v) => v, pressU: 'бар', dist: (v) => v, distU: 'км' }
        : { speed: (v) => v * 0.621371, speedU: 'миль/ч', temp: (v) => v * 9 / 5 + 32, tempU: '\u00b0F', press: (v) => v * 14.5038, pressU: 'psi', dist: (v) => v * 0.621371, distU: 'миль' };
}

/* ---------- Russian plural helper: 1 ошибка, 2 ошибки, 5 ошибок ---------- */
function plural(n, one, few, many) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a >= 11 && a <= 14) return many;
    if (b === 1) return one;
    if (b >= 2 && b <= 4) return few;
    return many;
}

/* ---------- ISO 14229 DTC status ---------- */
const STATUS_BITS = [
    ['Сбой сейчас', 'последняя проверка не пройдена'],
    ['Сбой в этой поездке', 'хотя бы раз после включения зажигания'],
    ['Ожидает подтверждения', 'сбой есть, но ещё не подтверждён'],
    ['Подтверждена', 'сохранена в памяти как ошибка'],
    ['Не проверялась после сброса', 'блок ещё не выполнял проверку'],
    ['Был сбой после сброса', 'хотя бы раз с момента очистки памяти'],
    ['Не проверялась в поездке', 'проверка ещё не запускалась'],
    ['Запрошено включение лампы', 'блок просит включить предупреждающую лампу'],
];
function statusBits(b) { return STATUS_BITS.map((s, i) => ({ name: s[0], words: s[1], on: !!(b & (1 << i)) })); }

const SEV_RANK = { crit: 3, warn: 2, dim: 1 };
/** ISO status byte -> { label, sev, key } (same rules as the kit's Fault Scanner). */
function statusOf(b) {
    if (b & 0x01) return { label: 'АКТИВНА', sev: 'crit', key: 'active' };
    if (b & 0x80) return { label: 'ЛАМПА ВКЛ.', sev: 'crit', key: 'active' };
    if (b & 0x04) return { label: 'ОЖИДАЕТ', sev: 'warn', key: 'pending' };
    if (b & 0x08) return { label: 'СОХРАНЕНА', sev: 'warn', key: 'stored' };
    return { label: 'ИСТОРИЯ', sev: 'dim', key: 'history' };
}

/**
 * Scan replies (Map address -> { ok, nrc, dtcs:[{code,status}] }) -> flat, sorted fault list + counts.
 * Only faults the unit actually returned are counted; silent/NRC units are reported separately.
 */
function collectFaults(replies) {
    const faults = [], silent = [], refused = [];
    if (replies && typeof replies.forEach === 'function') {
        replies.forEach((p, addr) => {
            if (!p || p.ok === false) {
                if (p && p.nrc != null) refused.push({ addr, nrc: p.nrc }); else silent.push(addr);
                return;
            }
            (p.dtcs || []).forEach((d) => {
                const s = statusOf(d.status);
                faults.push({ addr, code: String(d.code).toUpperCase(), status: d.status, label: s.label, sev: s.sev, key: s.key, mem: 'fault' });
            });
        });
    }
    faults.sort((a, b) => (SEV_RANK[b.sev] - SEV_RANK[a.sev]) || a.addr - b.addr || a.code.localeCompare(b.code));
    const counts = { active: 0, pending: 0, stored: 0, history: 0, total: faults.length };
    faults.forEach((f) => { counts[f.key]++; });
    return { faults, counts, silent, refused, units: replies ? replies.size : 0 };
}

/* ---------- fault context (19 03 / 19 04 / 19 06) ---------- */
const codeBytes = (code) => { const n = parseInt(code, 16); return [(n >> 16) & 0xFF, (n >> 8) & 0xFF, n & 0xFF]; };
const sameCode = (u, at, code) => { const b = codeBytes(code); return u[at] === b[0] && u[at + 1] === b[1] && u[at + 2] === b[2]; };
function parseFaultIds(uds, code) {
    if (!uds || uds[0] !== 0x59 || uds[1] !== 0x03) return null;
    const out = [];
    for (let i = 2; i + 4 <= uds.length; i += 4) if (sameCode(uds, i, code)) out.push(uds[i + 3]);
    return out;
}
function parseSnapshot(uds, code) {
    if (!uds || uds[0] !== 0x59 || uds[1] !== 0x04 || uds.length < 6 || !sameCode(uds, 2, code)) return null;
    const out = { status: uds[5], record: null, count: null, did: null, data: [] };
    if (uds.length >= 10) {
        out.record = uds[6]; out.count = uds[7]; out.did = (uds[8] << 8) | uds[9]; out.data = uds.slice(10);
    }
    return out;
}
function parseExtended(uds, code) {
    if (!uds || uds[0] !== 0x59 || uds[1] !== 0x06 || uds.length < 6 || !sameCode(uds, 2, code)) return null;
    return { status: uds[5], data: uds.slice(6) };
}
const bytesHex = (a) => (a || []).map((b) => hex(b)).join(' ');

/* ---------- Check Control ---------- */
function walkObjects(v, fn, depth) {
    if (!v || typeof v !== 'object' || (depth || 0) > 6) return;
    if (Array.isArray(v)) { v.slice(0, 200).forEach((x) => walkObjects(x, fn, (depth || 0) + 1)); return; }
    fn(v);
    Object.keys(v).slice(0, 60).forEach((k) => { if (v[k] && typeof v[k] === 'object') walkObjects(v[k], fn, (depth || 0) + 1); });
}
/** Active Check Control messages from CheckControlMaster.basicList, named from KombiInterface_2 ccList. */
function checkControl(basicList, nameList) {
    const active = new Map();
    walkObjects(basicList, (o) => {
        if (o.ccmId === undefined) return;
        const on = o.activeState === 'AKTIV' || o.activeState === 0 || o.activeState === '1' || o.activeState === 1;
        const id = String(o.ccmId);
        if (on) active.set(id, { id, ecu: o.requestorDiagAddr, reason: o.reason === undefined ? null : String(o.reason) });
        else active.delete(id);
    });
    const names = new Map();
    walkObjects(nameList, (o) => {
        const id = o.cCIdentifier !== undefined ? o.cCIdentifier : o.cCIdentifer;
        if (id === undefined) return;
        const name = o.cCShortName || o.cCName || o.cCText || '';
        if (name) names.set(String(id), { name: String(name).replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 80), colour: o.cCColor });
    });
    const out = [];
    active.forEach((m, id) => {
        const n = names.get(id) || {};
        out.push({ id, ecu: m.ecu, reason: m.reason, name: n.name || ('Check Control ' + id), colour: n.colour || 'YELLOW' });
    });
    return out.slice(0, 20);
}

/* ---------- Condition Based Service (broadcast list) ---------- */
const CBS_NAMES = {
    0x01: 'Масло двигателя', 0x02: 'Передние колодки', 0x03: 'Тормозная жидкость', 0x05: 'Сервисный пакет',
    0x06: 'Задние колодки', 0x07: 'Сажевый фильтр', 0x08: 'Состояние батареи', 0x0A: 'Свечи / накал',
    0x0D: 'Присадка AdBlue', 0x11: 'Проверка авто', 0x14: 'Подготовка к продаже', 0x15: 'Обкатка',
    0x17: 'Водяной фильтр', 0x20: 'Техосмотр', 0x21: 'Экологический тест', 0x23: 'Масло КПП',
    0x31: 'Шины', 0x32: 'Сцепление', 0x33: 'Газовые упоры капота', 0x34: 'Аптечка', 0x35: 'Ремкомплект шин',
    0x36: 'Катализатор', 0x37: 'Амортизаторы', 0x64: 'Проверка авто',
};
const CBS_COLOURS = { DEFAULT: 0, RED: 1, YELLOW: 2, GREEN: 3, ORANGE: 4 };
function findKey(v, key, depth) {
    if (!v || typeof v !== 'object' || (depth || 0) > 6) return null;
    if (key in v) return v;
    for (const k of Object.keys(v)) {
        if (v[k] && typeof v[k] === 'object') { const r = findKey(v[k], key, (depth || 0) + 1); if (r) return r; }
    }
    return null;
}
const cleanText = (s) => String(s == null ? '' : s).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
function cbsColour(c) { return typeof c === 'number' ? c : (CBS_COLOURS[String(c)] || 0); }
function parseCbs(v) {
    const arr = Array.isArray(v) ? v : (v && (v.cbsDataServiceList || v.value)) || [];
    if (!Array.isArray(arr)) return [];
    const out = [];
    arr.slice(0, 20).forEach((e) => {
        const s = findKey(e, 'cBSIdentifier');
        if (!s) return;
        const id = Number(s.cBSIdentifier);
        if (!isFinite(id) || id < 0 || id > 0xFF) return;
        const rawName = cleanText(s.cBSServcieName || s.cBSServiceName);
        out.push({
            id,
            name: CBS_NAMES[id] || rawName || ('Сервис ' + hex(id)),
            way: cleanText(s.cBSServiceWay), date: cleanText(s.cBSServiceDate),
            colour: cbsColour(s.cBSColor),
        });
    });
    return out;
}

/* ---------- health index ---------- */
/**
 * inp: { counts|null, checkControl, batteryPct, coolantC, serviceItems, scanDone }
 * Returns { score, band, tone, reasons } - score null until there is something to judge.
 */
function healthScore(inp) {
    const o = inp || {};
    let known = false, score = 100;
    const reasons = [];
    const c = o.counts;
    if (c && o.scanDone) {
        known = true;
        const pen = Math.min(55, c.active * 10 + c.pending * 4 + c.stored * 2 + c.history * 0.5);
        if (pen > 0) {
            score -= pen;
            if (c.active) reasons.push(c.active + ' ' + plural(c.active, 'активная ошибка', 'активные ошибки', 'активных ошибок'));
            if (c.pending) reasons.push(c.pending + ' ' + plural(c.pending, 'ожидает', 'ожидают', 'ожидают') + ' подтверждения');
            if (c.stored) reasons.push(c.stored + ' ' + plural(c.stored, 'сохранённая', 'сохранённые', 'сохранённых'));
            if (!c.active && !c.pending && !c.stored) reasons.push(c.history + ' ' + plural(c.history, 'ошибка', 'ошибки', 'ошибок') + ' в истории');
        }
    }
    const cc = Array.isArray(o.checkControl) ? o.checkControl.length : 0;
    if (cc) { known = true; const p = Math.min(12, cc * 4); score -= p; reasons.push(cc + ' ' + plural(cc, 'сообщение', 'сообщения', 'сообщений') + ' Check Control'); }
    if (isNum(o.batteryPct)) {
        known = true;
        if (o.batteryPct < 30) { score -= 15; reasons.push('АКБ 12 В разряжена (' + Math.round(o.batteryPct) + ' %)'); }
        else if (o.batteryPct < 40) { score -= 9; reasons.push('Заряд АКБ ' + Math.round(o.batteryPct) + ' %'); }
        else if (o.batteryPct < 50) { score -= 4; reasons.push('Заряд АКБ ' + Math.round(o.batteryPct) + ' %'); }
    }
    if (isNum(o.coolantC)) {
        known = true;
        if (o.coolantC > 115) { score -= 8; reasons.push('ОЖ перегрета (' + Math.round(o.coolantC) + ' \u00b0C)'); }
        else if (o.coolantC < 60 && o.coolantC > -39) { /* cold engine is normal before warm-up, not a fault */ }
    }
    if (Array.isArray(o.serviceItems)) {
        const due = o.serviceItems.filter((s) => s.colour === 1).length;
        const soon = o.serviceItems.filter((s) => s.colour === 2 || s.colour === 4).length;
        if (due || soon) {
            known = true;
            score -= Math.min(12, due * 6 + soon * 2);
            if (due) reasons.push('Просрочено работ по ТО: ' + due);
            else reasons.push('Скоро работ по ТО: ' + soon);
        }
    }
    score = clamp(Math.round(score), 0, 100);
    const band = !known ? 'НЕТ ДАННЫХ' : score >= 85 ? 'ОТЛИЧНО' : score >= 65 ? 'ХОРОШО' : score >= 40 ? 'ВНИМАНИЕ' : 'КРИТИЧНО';
    const tone = !known ? 'dim' : score >= 85 ? 'ok' : score >= 65 ? 'accent' : score >= 40 ? 'warn' : 'crit';
    return { score: known ? score : null, band, tone, reasons: reasons.slice(0, 5) };
}

/* ---------- time ---------- */
function clockText(at) {
    if (!at) return 'никогда';
    const d = new Date(at);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function agoText(at, now) {
    if (!at) return 'никогда';
    const s = Math.max(0, Math.round(((now || Date.now()) - at) / 1000));
    if (s < 10) return 'только что';
    if (s < 60) return s + ' с назад';
    if (s < 3600) { const m = Math.round(s / 60); return m + ' мин назад'; }
    const h = Math.round(s / 3600); return h + ' ч назад';
}

/** Validate a saved scan from disk before using it (never trust local JSON blindly). */
function sanitizeScan(s) {
    if (!s || typeof s !== 'object' || !isNum(s.at) || !Array.isArray(s.ecus)) return null;
    const ecus = [];
    s.ecus.slice(0, 128).forEach((e) => {
        if (!e || !isNum(e.addr)) return;
        const dtcs = Array.isArray(e.dtcs) ? e.dtcs.slice(0, 64).map((d) => ({ code: String(d.code || '').toUpperCase().slice(0, 6), status: Number(d.status) & 0xFF })).filter((d) => /^[0-9A-F]{6}$/.test(d.code)) : [];
        ecus.push({ addr: e.addr & 0xFF, nrc: e.nrc == null ? null : Number(e.nrc) & 0xFF, dtcs });
    });
    return { at: s.at, demo: !!s.demo, ecus };
}

module.exports = {
    ECU_RU, G0, isNum, clamp, hex, fmt, scaled, tyrePressureBar, tyreTempC, pressureUnitOf, tempUnitOf, displayUnits, plural,
    STATUS_BITS, statusBits, statusOf, SEV_RANK, collectFaults,
    codeBytes, parseFaultIds, parseSnapshot, parseExtended, bytesHex,
    walkObjects, checkControl, CBS_NAMES, parseCbs, healthScore, clockText, agoText, sanitizeScan,
};
