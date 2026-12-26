'use strict';
// node kit/tools/test_diag_hub.js  -  no SDK, car or renderer needed.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime'), APP = path.join(ROOT, 'apps', 'diag_hub');
let app = null;
const load = Module._load;
Module._load = function (req, parent, isMain) {
    if (req === './kit/mgu') return { run(a) { app = a; } };
    if (req.indexOf('./kit/') === 0) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};
const { ReadOnlyLink, check } = require(path.join(APP, 'link.js'));
const M = require(path.join(APP, 'model.js'));
const LINK = require(path.join(APP, 'link.js'));
const DEMO = require(path.join(APP, 'demo.js'));
const W = require(path.join(APP, 'widget.js'));
const { ScaledCanvas } = require(path.join(KIT, 'canvas'));

/* ---------- 1. read-only allow-list ---------- */
const allow = [
    [0x12, 0x22, [0xF4, 0x42], false], [0xDF, 0x22, [0xF1, 0x50], true], [0x12, 0x22, [0xF4, 0x42, 0xF4, 0x5C], false],
    [0x12, 0x01, [0x42], false], [0xDF, 0x19, [0x02, 0x0C], true], [0x12, 0x19, [0x02, 0xFF], false],
    [0x12, 0x19, [0x03], false], [0x12, 0x19, [0x04, 0x1F, 0x0A, 0x80, 0x01], false], [0x12, 0x19, [0x06, 0x1F, 0x0A, 0x80, 0xFF], false],
];
allow.forEach((c) => assert.strictEqual(check(c[0], c[1], c[2], c[3]), true, 'should allow ' + c.join('/')));
const deny = [
    [0xDF, 0x14, [0xFF, 0xFF, 0xFF], true], [0x12, 0x14, [0xFF, 0xFF, 0xFF], false],       // clear fault memory
    [0x12, 0x2E, [0xF1, 0x90, 0x00], false],                                                 // write DID
    [0x12, 0x2F, [0x6F, 0x60, 0xFD, 0x03], false],                                           // I/O control
    [0x12, 0x31, [0x01, 0x02, 0x03], false],                                                 // routine
    [0x12, 0x10, [0x03], false], [0x12, 0x11, [0x01], false],                                 // session / reset
    [0x12, 0x27, [0x01], false], [0x12, 0x28, [0x03], false], [0x12, 0x85, [0x02], false], [0x12, 0x34, [0x00], false],
    [0xDF, 0x19, [0x04, 0x1F, 0x0A, 0x80, 0x01], true], [0xDF, 0x19, [0x03], true], [0xDF, 0x19, [0x06, 0x1F, 0x0A, 0x80, 0xFF], true],
    [0xDF, 0x01, [0x42], true], [0xDF, 0x22, [0xF1, 0x90], true], [0x12, 0x22, [0xF1, 0x50], true],
    [0x12, 0x19, [0x06, 0x1F, 0x0A, 0x80, 0x01], false], [0x12, 0x19, [0x0A], false], [0x12, 0x19, [0x17, 0xFF, 0x01], false],
    [0x12, 0x19, [0x04, 0x1F, 0x0A], false], [0x12, 0x22, [], false], [0x12, 0x22, [0xF4], false],
    [0x12, 0x22, [0xF4, 0x42, 0xF4, 0x42, 0xF4, 0x42, 0xF4, 0x42, 0xF4, 0x42, 0xF4, 0x42, 0xF4, 0x42, 0xF4, 0x42, 0xF4, 0x42], false],
    [0x12, 0x01, [0x42, 0x43], false], [0x12, 0x01, [0x1FF], false], [0x1FF, 0x22, [0xF4, 0x42], false],
];
deny.forEach((c) => assert.throws(() => check(c[0], c[1], c[2], c[3]), /read-only/, 'should block ' + c.join('/')));
assert.throws(() => check(0x12, 0x22, [0xF4, 'x'], false), /read-only/);
assert.throws(() => check(0x12, 0x22, [0xF4, 0x42], 'yes'), /read-only/);
// prototype pollution must not widen the allow-list
Object.prototype[0x14] = 'x'; Object.prototype[0x0A] = 'x'; Object.prototype['toString'] = 'x';
assert.throws(() => check(0x12, 0x14, [0xFF, 0xFF, 0xFF], false), /read-only/, 'polluted Object.prototype must not allow 0x14');
assert.throws(() => check(0x12, 0x19, [0x0A], false), /read-only/, 'polluted Object.prototype must not allow 19 0A');
delete Object.prototype[0x14]; delete Object.prototype[0x0A]; delete Object.prototype['toString'];

/* ---------- 2. model helpers ---------- */
const replies = new Map([
    [0x12, { ok: true, nrc: null, dtcs: [{ code: '1F0A80', status: 0x09 }, { code: '2E8D01', status: 0x08 }] }],
    [0x40, { ok: true, nrc: null, dtcs: [{ code: '8040B1', status: 0x04 }] }],
    [0x60, { ok: true, nrc: null, dtcs: [{ code: '930C20', status: 0x20 }] }],
    [0x18, { ok: false, nrc: 0x11, dtcs: [] }],
]);
const col = M.collectFaults(replies);
assert.strictEqual(col.counts.total, 4);
assert.strictEqual(col.counts.active, 1);
assert.strictEqual(col.counts.pending, 1);
assert.strictEqual(col.counts.stored, 1);
assert.strictEqual(col.counts.history, 1);
assert.strictEqual(col.faults[0].code, '1F0A80', 'active fault sorts first');
assert.strictEqual(col.refused.length, 1);
assert.strictEqual(M.statusOf(0x09).label, 'АКТИВНА');
assert.strictEqual(M.statusOf(0x04).label, 'ОЖИДАЕТ');
assert.strictEqual(M.statusBits(0x09).filter((b) => b.on).length, 2);
assert.deepStrictEqual(M.parseFaultIds([0x59, 0x03, 0x1F, 0x0A, 0x80, 0x01, 0x2E, 0x8D, 0x01, 0x02, 0x1F, 0x0A, 0x80, 0x03], '1F0A80'), [1, 3]);
assert.strictEqual(M.parseSnapshot([0x59, 0x04, 0x1F, 0x0A, 0x80, 0x09, 0x01, 0x01, 0x17, 0x00, 0x0B, 0xB8], '1F0A80').did, 0x1700);
assert.strictEqual(M.parseExtended([0x59, 0x06, 0x1F, 0x0A, 0x80, 0x09, 0x01, 0x05], '1F0A80').data.length, 2);
assert.strictEqual(M.parseSnapshot([0x59, 0x04, 0x2E, 0x8D, 0x01, 0x08, 0x01], '1F0A80'), null);
assert(Math.abs(M.tyrePressureBar(24, 'BAR') - 2.4) < 1e-9);
assert(Math.abs(M.tyrePressureBar(350, 'PSI') - 2.413) < 0.01);
assert.strictEqual(M.tyrePressureBar(65532, 'BAR'), null);
const cbs = M.parseCbs([{ cBSIdentifier: 1, cBSServcieName: 'Engine oil', cBSServiceWay: '9 800 km', cBSServiceDate: '09/2027', cBSColor: 'GREEN' }]);
assert.strictEqual(cbs[0].name, 'Масло двигателя'); assert.strictEqual(cbs[0].colour, 3);
const cc = M.checkControl({ basicList: [{ ccmId: 12, activeState: 'AKTIV', requestorDiagAddr: 64, reason: 1 }, { ccmId: 13, activeState: 'INAKTIV' }] }, { ccList: [{ cCIdentifier: 12, cCShortName: 'Низкий уровень омывайки', cCColor: 'YELLOW' }] });
assert.strictEqual(cc.length, 1); assert.strictEqual(cc[0].name, 'Низкий уровень омывайки');
const h0 = M.healthScore({});
assert.strictEqual(h0.score, null); assert.strictEqual(h0.band, 'НЕТ ДАННЫХ');
const h1 = M.healthScore({ counts: { active: 0, pending: 0, stored: 0, history: 0, total: 0 }, scanDone: true });
assert.strictEqual(h1.score, 100); assert.strictEqual(h1.band, 'ОТЛИЧНО');
assert.strictEqual(M.plural(1, 'ошибка', 'ошибки', 'ошибок'), 'ошибка');
assert.strictEqual(M.plural(2, 'ошибка', 'ошибки', 'ошибок'), 'ошибки');
assert.strictEqual(M.plural(5, 'ошибка', 'ошибки', 'ошибок'), 'ошибок');
const h2 = M.healthScore({ counts: { active: 3, pending: 1, stored: 2, history: 0, total: 6 }, scanDone: true, batteryPct: 25, serviceItems: [{ colour: 1 }] });
assert(h2.score < 50, 'many faults + low battery + due service must lower the score: ' + h2.score);
const scanSaved = M.sanitizeScan({ at: 1, ecus: [{ addr: 0x12, dtcs: [{ code: '1f0a80', status: 9 }] }, { addr: 'bad' }] });
assert.strictEqual(scanSaved.ecus.length, 1); assert.strictEqual(scanSaved.ecus[0].dtcs[0].code, '1F0A80');
assert.strictEqual(M.sanitizeScan({ nope: true }), null);
assert.strictEqual(DEMO.scan().ecus.length, 6);

/* ---------- 2b. widget: black BMW M palette and smooth temperature colours (blue -> white -> amber -> red) ---------- */
const rgbOf = (hex) => {
    assert(/^#[0-9A-Fa-f]{6}$/.test(hex), 'hex colour expected: ' + hex);
    return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
};
const isBlue = (c) => c[2] > 200 && c[2] - c[0] > 100;
const isNeutral = (c) => Math.min(c[0], c[1], c[2]) > 200 && Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) < 40;
const isAmber = (c) => c[0] > 220 && c[1] > 120 && c[1] < 220 && c[2] < 110;
const isRed = (c) => c[0] > 220 && c[1] < 100 && c[2] < 110;
const mPal = W.PALETTES.m;
assert.deepStrictEqual(Object.keys(W.PALETTES), ['m'], 'the only widget theme is the black BMW M one');
const bgRgb = rgbOf(mPal.bg);
assert(bgRgb[0] < 24 && bgRgb[1] < 24 && bgRgb[2] < 24, 'widget background is black / near-black: ' + mPal.bg);
assert(Math.min(rgbOf(mPal.text)[0], rgbOf(mPal.text)[1], rgbOf(mPal.text)[2]) >= 250, 'values are bright white');
assert(Math.min(rgbOf(mPal.label)[0], rgbOf(mPal.label)[1], rgbOf(mPal.label)[2]) > 180, 'labels are light and readable on black');
assert(mPal.stripes.length === 3 && isBlue(rgbOf(mPal.stripes[0])) && rgbOf(mPal.stripes[1])[2] - rgbOf(mPal.stripes[1])[0] > 60 && isRed(rgbOf(mPal.stripes[2])), 'M tri-colour stripes: light blue, dark blue, red');

// realistic ranges: coolant 40..130 (normal ~70..105, red >115), oil 50..150 (~70..120, red >135), gearbox 30..140 (~50..105, red >120)
const SENSORS = {
    coolant: { min: 40, max: 130, red: 115, normal: 90, amber: 109 },
    oil: { min: 50, max: 150, red: 135, normal: 95, amber: 126 },
    gearbox: { min: 30, max: 140, red: 120, normal: 80, amber: 110 },
};
assert.deepStrictEqual(Object.keys(W.TEMP_STOPS), ['coolant', 'oil', 'gearbox'], 'smooth ramp is defined per sensor');
assert.deepStrictEqual(Object.keys(SENSORS).map((k) => [W.TEMP_STOPS[k][0][0], W.TEMP_STOPS[k][W.TEMP_STOPS[k].length - 1][0]]), [[40, 130], [50, 150], [30, 140]], 'ramp ranges: coolant 40-130, oil 50-150, gearbox 30-140 °C');
Object.keys(SENSORS).forEach((k) => {
    const s = SENSORS[k], col = (v) => W.tempColor(v, k);
    assert(typeof col(s.normal) === 'string' && /^#[0-9A-F]{6}$/.test(col(s.normal)), k + ': tempColor returns an opaque hex colour');
    assert(isBlue(rgbOf(col(s.min))), k + ': cold ' + s.min + ' °C is bright blue: ' + col(s.min));
    assert(isBlue(rgbOf(col(s.min + 10))) && col(s.min + 10) !== col(s.min), k + ': intermediate cold (' + (s.min + 10) + ' °C) is still blue and not the endpoint colour: ' + col(s.min + 10));
    assert(isNeutral(rgbOf(col(s.normal - 8))) && isNeutral(rgbOf(col(s.normal))) && isNeutral(rgbOf(col(s.normal + 8))), k + ': normal band around ' + s.normal + ' °C is neutral silver-white on black: ' + col(s.normal));
    assert(isAmber(rgbOf(col(s.amber))), k + ': warm ' + s.amber + ' °C is amber: ' + col(s.amber));
    assert(isRed(rgbOf(col(s.red))), k + ': red zone threshold ' + s.red + ' °C is bright red: ' + col(s.red));
    assert.strictEqual(col(s.red), col(s.max), k + ': stays red up to ' + s.max + ' °C');
    assert.strictEqual(col(s.red + 10), col(s.red), k + ': overheat above the red zone stays red');
    // continuity: 0.1 °C steps change RGB only slightly across the whole range (no threshold jumps)
    let prev = rgbOf(col(s.min - 10)), maxStep = 0;
    const distinct = {};
    for (let i = Math.round((s.min - 10) * 10); i <= Math.round((s.max + 10) * 10); i++) {
        const c = col(i / 10), rc = rgbOf(c);
        maxStep = Math.max(maxStep, Math.abs(rc[0] - prev[0]), Math.abs(rc[1] - prev[1]), Math.abs(rc[2] - prev[2]));
        prev = rc;
        distinct[c] = 1;
    }
    assert(maxStep <= 6, k + ': colour changes smoothly (max RGB step per 0.1 °C is ' + maxStep + ')');
    assert(Object.keys(distinct).length > 60, k + ': ramp passes through many intermediate colours, not a few switched ones: ' + Object.keys(distinct).length);
    // no jump at the red threshold or at the old warning cut-offs (1 °C window)
    [s.red, 105, 120].forEach((t) => {
        const a = rgbOf(col(t - 0.5)), b = rgbOf(col(t + 0.5));
        const dd = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
        assert(dd <= 45, k + ': no colour jump around ' + t + ' °C (delta ' + dd + ')');
    });
    // warm side blends amber -> red instead of jumping from white to red
    const mid = rgbOf(col((s.amber + s.red) / 2));
    assert(mid[0] > 220 && mid[1] > 60 && mid[1] < 160 && mid[2] < 110, k + ': between amber and red there is a red-orange blend: ' + col((s.amber + s.red) / 2));
    assert(W.tempValueColor(s.normal, k) === col(s.normal) && W.tempValueColor(s.red, k) === col(s.red), k + ': digits use the same ramp as accents/bars');
    assert.strictEqual(col(s.min - 20), col(s.min), k + ': below the scale holds cold blue');
    assert.strictEqual(col(s.max + 20), col(s.max), k + ': above the scale holds hot red');
});
const greyRgb = rgbOf(mPal.muted);
assert.strictEqual(W.tempColor(null, 'coolant'), mPal.muted, 'no data (null) is muted grey');
[undefined, NaN, Infinity, -Infinity, '90', {}].forEach((bad, i) => assert.strictEqual(W.tempColor(bad, 'oil'), mPal.muted, 'no data (case ' + i + ') is muted grey'));
assert.strictEqual(W.tempColor(90, 'unknown'), mPal.muted, 'unknown sensor kind is muted grey');
assert(Math.max(greyRgb[0], greyRgb[1], greyRgb[2]) < 190 && Math.max(greyRgb[0], greyRgb[1], greyRgb[2]) - Math.min(greyRgb[0], greyRgb[1], greyRgb[2]) < 40, 'no-data colour is a readable muted grey on black: ' + mPal.muted);

// drawing: six large tiles (Л.С., Н/М, ЗАРЯД АКБ / ОЖ, МАСЛО ДВС, МАСЛО АКПП), no PULSE heading, no faults card,
// labels stay neutral, digits/accents/gauges carry the smooth colour, metric and imperial stay threshold-correct
const metricCv = new ScaledCanvas(384, 256, 2);     // real font metrics for the recording canvas
function textCanvas() {
    const calls = { text: [], roundRect: [], fillRect: [], card: [], strokeRoundRect: [] };
    const tw = (str, size, opts) => metricCv.textWidth(String(str), size, opts || {});
    return {
        calls,
        text(str, x, y, size, color, opts) { calls.text.push({ str: String(str), x, y, size, color, opts: opts || {} }); return tw(str, size, opts); },
        textWidth: tw,
        fillRect(...a) { calls.fillRect.push(a); }, gradientRect() {},
        roundRect(...a) { calls.roundRect.push(a); }, strokeRoundRect(...a) { calls.strokeRoundRect.push(a); },
        card(...a) { calls.card.push(a); }, fill() {}, circle() {}, arc() {}, line() {},
    };
}
const drawText = (data, theme) => { const cv = textCanvas(); W.drawBig(cv, 384, 256, data, { safe: [0.025, 0.03], theme: theme || 'm' }); return cv; };
const findText = (cv, str) => cv.calls.text.filter((c) => c.str === str);
const colOf = (cv, s) => { const c = findText(cv, s); assert.strictEqual(c.length, 1, 'exactly one "' + s + '" text drawn'); return c[0].color; };
const accent = (cv, col) => cv.calls.roundRect.some((a) => a[2] === 28 && a[3] === 3.5 && a[5] === col);
const gauge = (cv, col) => cv.calls.roundRect.some((a) => a[3] === 7 && a[5] === col);
const TILE_LABELS = ['Л.С.', 'Н/М', 'ЗАРЯД АКБ', 'ОЖ', 'МАСЛО ДВС', 'МАСЛО АКПП'];

const mc = drawText({ coolant: 46, oil: 95, gearbox: 125, batteryPct: 78, powerHp: 340, torqueNm: 450, temp: (v) => v, tempU: '°C', demo: true });
assert(mc.calls.fillRect.some((a) => a[0] === 0 && a[1] === 0 && a[2] === 384 && a[3] === 256 && a[4] === mPal.bg), 'widget paints its own opaque black full-bleed background');
TILE_LABELS.concat(['ДЕМО', '12 В', 'л.с.', 'Н·м', '340', '450', '78', '46', '95', '125']).forEach((s) => assert.strictEqual(findText(mc, s).length, 1, 'widget draws "' + s + '" exactly once'));
['PULSE', 'ДИАГНОСТИКА', 'ОШИБКИ', 'шт', 'ошибок нет', 'активная', 'нет скана'].forEach((s) => assert.strictEqual(findText(mc, s).length, 0, 'widget no longer draws "' + s + '"'));
assert.strictEqual(mc.calls.text.length, 20, '20 text runs only: 6 labels + 6 values + 6 units + "12 В" + ДЕМО (no heading, no faults card)');

// six large tiles in a 3 x 2 grid filling the 384x256 picture (modest 10 x 8 safe margins, 8 px gaps, 18 px M accent strip)
assert.strictEqual(mc.calls.card.length, 6, 'exactly six tiles are drawn');
const cards = mc.calls.card.map((c) => [c[0], c[1], c[2], c[3]]);
assert.deepStrictEqual(cards, [[10, 26, 116, 107], [134, 26, 116, 107], [258, 26, 116, 107], [10, 141, 116, 107], [134, 141, 116, 107], [258, 141, 116, 107]], 'tiles form a 3 x 2 grid: Л.С. | Н/М | ЗАРЯД АКБ / ОЖ | МАСЛО ДВС | МАСЛО АКПП');
const covered = cards.reduce((s, c) => s + c[2] * c[3], 0) / (384 * 256);
assert(covered > 0.75, 'six tiles cover ' + Math.round(covered * 100) + '% of the 384x256 widget picture (old layout: 35%)');
assert(cards[0][0] <= 12 && cards[2][0] + 116 >= 372 && cards[0][1] <= 28 && cards[3][1] + 107 >= 246, 'tiles reach close to the widget edges with only modest safe margins');
assert(mc.calls.card.every((c) => c[4] === 9), 'tiles use the same rounded corners');
TILE_LABELS.forEach((s, i) => {
    const c = findText(mc, s)[0], card = cards[i];
    assert.strictEqual(c.x, card[0] + 12, 'label "' + s + '" sits inside its tile');
    assert(c.y > card[1] && c.y < card[1] + 40, 'label "' + s + '" is in the tile header');
    assert(c.size >= 10.5, 'label "' + s + '" is large enough to read at widget size: ' + c.size);
    assert.strictEqual(c.color, mPal.label, 'label "' + s + '" is neutral and readable on black');
});
const vCold = findText(mc, '46')[0], v95 = findText(mc, '95')[0], v125 = findText(mc, '125')[0];
[vCold, v95, v125].forEach((c) => { assert.strictEqual(c.size, 42, 'temperature digits are drawn large (42 pt): ' + c.str); assert(c.y > cards[3][1] + 50 && c.y < cards[3][1] + 90, 'digits sit in the lower half of the tile'); });
assert.strictEqual(vCold.color, W.tempColor(46, 'coolant'), 'coolant digits use the smooth ramp at 46 °C');
assert.notStrictEqual(vCold.color, W.tempColor(40, 'coolant'), 'cold coolant digits are the interpolated blue, not just the 40 °C endpoint: ' + vCold.color);
assert.strictEqual(v95.color, W.tempColor(95, 'oil'), 'oil digits use the smooth ramp at 95 °C');
assert.strictEqual(v125.color, W.tempColor(125, 'gearbox'), 'gearbox digits use the smooth ramp at 125 °C');
assert(isBlue(rgbOf(vCold.color)) && isNeutral(rgbOf(v95.color)) && isRed(rgbOf(v125.color)), 'drawn digits: cold blue, normal white, hot red');
const hpTxt = findText(mc, '340')[0], nmTxt = findText(mc, '450')[0], batTxt = findText(mc, '78')[0];
[hpTxt, nmTxt, batTxt].forEach((c) => { assert.strictEqual(c.size, 42, 'hp / torque / battery digits are large (42 pt)'); assert.strictEqual(c.color, mPal.text, 'hp / torque / battery values are bright white on black'); assert(c.y > cards[0][1] + 50 && c.y < cards[0][1] + 90, 'value sits in the lower half of its tile'); });
assert(accent(mc, mPal.power) && gauge(mc, mPal.power), 'Л.С. tile accent and gauge use the M light blue');
assert(accent(mc, mPal.torque) && gauge(mc, mPal.torque), 'Н/М tile accent and gauge use the M blue');
assert(accent(mc, W.batteryColor(78)) && gauge(mc, W.batteryColor(78)), 'battery tile accent and gauge use the battery status colour');
assert(accent(mc, W.tempColor(46, 'coolant')) && gauge(mc, W.tempColor(46, 'coolant')), 'cold coolant accent bar and gauge use the smooth blue');
assert.notStrictEqual(W.tempColor(46, 'coolant'), W.tempColor(40, 'coolant'), 'cold coolant accent uses the interpolated colour');
assert(accent(mc, W.tempColor(95, 'oil')) && gauge(mc, W.tempColor(95, 'oil')), 'normal oil accent bar and gauge use the smooth white');
assert(accent(mc, W.tempColor(125, 'gearbox')) && gauge(mc, W.tempColor(125, 'gearbox')), 'hot gearbox accent bar and gauge use the smooth red');
const bars = mc.calls.roundRect.filter((a) => a[3] === 7 && a[4] === 3.5);
assert.strictEqual(bars.length, 15, 'every tile has a 7 px bar: 6 tracks + 3 temperature red zones + 6 value fills');
assert.strictEqual(mc.calls.roundRect.filter((a) => a[3] === 7 && a[5] === mPal.track).length, 6, 'six bar tracks');
assert.strictEqual(mc.calls.roundRect.filter((a) => a[3] === 7 && a[5] === mPal.redZone).length, 3, 'three red zones (temperature gauges only)');

// imperial: digits are °F (d.temp), the ramp is fed the real °C value; hp and torque stay metric (Л.С. / Н·м)
const ic = drawText({ coolant: 120, oil: 30, gearbox: 70, batteryPct: 78, powerHp: 340, torqueNm: 450, temp: (v) => v * 9 / 5 + 32, tempU: '°F', demo: false });
assert.strictEqual(findText(ic, 'ДЕМО').length, 0, 'no ДЕМО badge without demo data');
assert.strictEqual(findText(ic, '340').length, 1, 'hp stays metric and is not converted in imperial units');
assert.strictEqual(findText(ic, '450').length, 1, 'torque stays metric and is not converted in imperial units');
assert.strictEqual(findText(ic, 'л.с.').length, 1, 'hp unit л.с. stays in imperial mode');
assert.strictEqual(findText(ic, 'Н·м').length, 1, 'torque unit Н·м stays in imperial mode');
assert.strictEqual(colOf(ic, '340'), mPal.text, 'hp digit stays white');
assert.strictEqual(findText(ic, '248').length, 1, 'imperial coolant 120 °C is displayed as 248 °F');
assert.strictEqual(findText(ic, '86').length, 1, 'imperial oil 30 °C is displayed as 86 °F');
assert.strictEqual(findText(ic, '158').length, 1, 'imperial gearbox 70 °C is displayed as 158 °F');
assert.strictEqual(findText(ic, '°F').length, 3, 'imperial unit is shown on all three temperature tiles');
assert.strictEqual(colOf(ic, '248'), W.tempColor(120, 'coolant'), 'imperial coolant 248 °F (120 °C) is coloured by its real °C value');
assert(isRed(rgbOf(colOf(ic, '248'))), 'imperial hot coolant is red');
assert.strictEqual(colOf(ic, '86'), W.tempColor(30, 'oil'), 'imperial oil 86 °F (30 °C) is coloured by its real °C value');
assert(isBlue(rgbOf(colOf(ic, '86'))), 'imperial cold oil (86 °F) is blue, not warm by the °F number');
assert.strictEqual(colOf(ic, '158'), W.tempColor(70, 'gearbox'), 'imperial gearbox 158 °F (70 °C) is coloured by its real °C value');
assert(isNeutral(rgbOf(colOf(ic, '158'))), 'imperial normal gearbox (158 °F) stays neutral, not red by the °F number');
assert.notStrictEqual(colOf(ic, '158'), W.tempColor(158, 'gearbox'), 'the ramp is never fed the converted °F number');
assert(accent(ic, W.tempColor(120, 'coolant')) && accent(ic, W.tempColor(30, 'oil')) && accent(ic, W.tempColor(70, 'gearbox')), 'imperial accent bars are keyed on °C too');

// no data: dashes for all six values, muted grey, no invented numbers, demo badge only when demo is on
const nd = drawText({ coolant: null, oil: NaN, gearbox: undefined, batteryPct: null, powerHp: null, torqueNm: undefined, temp: (v) => v, tempU: '°C' });
assert.strictEqual(findText(nd, '--').length, 6, 'no data draws dashes for hp, torque, battery and all three temperatures');
assert(findText(nd, '--').every((c) => c.color === mPal.muted), 'no-data dashes stay muted grey');
TILE_LABELS.forEach((s) => assert.strictEqual(findText(nd, s).length, 1, 'no-data widget still shows the tile label ' + s));
assert.strictEqual(nd.calls.roundRect.filter((a) => a[2] === 28 && a[3] === 3.5 && a[5] === mPal.muted).length, 6, 'no-data accents on all six tiles are muted grey');
assert(!accent(nd, mPal.power) && !accent(nd, mPal.torque), 'no-data hp/torque tiles show no lit accent');
const ndFills = nd.calls.roundRect.filter((a) => a[3] === 7 && [mPal.power, mPal.torque, mPal.blue, mPal.amber, mPal.coral, mPal.muted].indexOf(a[5]) >= 0);
assert.strictEqual(ndFills.length, 0, 'no-data gauges are empty (no value fill), only the track and temperature red zones are drawn');
assert.strictEqual(findText(nd, 'ДЕМО').length, 0, 'no ДЕМО badge in the no-data picture');

// rounding: hp and torque are shown as whole numbers (340.4 -> 340, 449.6 -> 450); 3-digit values fit inside their tiles
const rnd = drawText({ coolant: 93, oil: 103, gearbox: 86, batteryPct: 100, powerHp: 340.4, torqueNm: 449.6, temp: (v) => v, tempU: '°C' });
assert.strictEqual(findText(rnd, '340').length, 1, 'hp rounds to a whole number');
assert.strictEqual(findText(rnd, '450').length, 1, 'torque rounds to a whole number');
assert.strictEqual(findText(rnd, '100').length, 1, '100 % fits');
TILE_LABELS.forEach((s, i) => {
    const c = findText(rnd, s)[0], card = cards[i];
    assert(cvFit(rnd, c, card), 'label "' + s + '" fits inside tile ' + i + ' at 116 px width');
});
function cvFit(cv, c, card) {
    // real font width of the drawn run: labels and numbers must stay inside the 116 px tile with 12 px padding
    const w = metricCv.textWidth(c.str, c.size, c.opts);
    return c.x >= card[0] + 12 - 0.01 && c.x + w <= card[0] + card[2] - 12 + 0.01;
}
['340', '450', '100', '93', '103', '86'].forEach((s, i) => {
    const c = findText(rnd, s)[0], card = cards[i];
    assert(cvFit(rnd, c, card), 'value "' + s + '" at ' + c.size + ' pt fits inside its tile: ' + metricCv.textWidth(c.str, c.size, c.opts).toFixed(1) + ' px');
});
const units = findText(rnd, 'л.с.').concat(findText(rnd, 'Н·м')).concat(findText(rnd, '%')).concat(findText(rnd, '°C'));
assert.strictEqual(units.length, 6, 'all six tiles show their unit');
units.forEach((u, i) => {
    const card = cards[i], vc = findText(rnd, ['340', '450', '100', '93', '103', '86'][i])[0];
    const vw = metricCv.textWidth(vc.str, vc.size, vc.opts), uw = metricCv.textWidth(u.str, u.size, u.opts);
    assert(Math.abs(u.x - (card[0] + 12 + vw + 5)) < 0.02, 'unit "' + u.str + '" is drawn right after the value');
    assert(u.x + uw <= card[0] + card[2] - 10, 'unit "' + u.str + '" (' + uw.toFixed(1) + ' px) fits inside its tile');
});
// worst-case real values still fit: 3-digit hp/torque and 100 % / 3-digit temperatures (incl. hot 130/150/140)
[['999', '760', '100'], ['130', '150', '140']].forEach((vals) => {
    const cvx = drawText({ coolant: 130, oil: 150, gearbox: 140, batteryPct: 100, powerHp: 999, torqueNm: 760, temp: (v) => v, tempU: '°C' });
    vals.forEach((s, i) => {
        const c = findText(cvx, s)[0], card = cards[i];
        assert(c && cvFit(cvx, c, card), 'worst-case "' + s + '" fits inside its tile');
    });
    const us = findText(cvx, 'л.с.').concat(findText(cvx, 'Н·м')).concat(findText(cvx, '%')).concat(findText(cvx, '°C'));
    us.forEach((u, i) => {
        const card = cards[i], vc = findText(cvx, vals[i])[0];
        const end = u.x + metricCv.textWidth(u.str, u.size, u.opts);
        assert(end <= card[0] + card[2] - 10, 'worst-case unit "' + u.str + '" with "' + vals[i] + '" fits: ends at ' + end.toFixed(1) + ', tile inner edge ' + (card[0] + card[2] - 10));
    });
});

// picture: same opaque 768x512 black panel for big and small, legacy theme names fall back to it
const sample = { coolant: 93, oil: 103, gearbox: 86, batteryPct: 78, powerHp: 340, torqueNm: 450, temp: (v) => v, tempU: '°C' };
const picA = new ScaledCanvas(384, 256, 2), picB = new ScaledCanvas(384, 256, 2), picC = new ScaledCanvas(384, 256, 2);
W.drawBig(picA, 384, 256, sample, { safe: [0.025, 0.03], theme: 'm' });
W.drawBig(picB, 384, 256, sample);                                       // default theme + default safe margins
W.drawBig(picC, 384, 256, sample, { safe: [0.025, 0.03], theme: 'light' });   // old saved theme name
assert.strictEqual(picA.canvas.w, 768); assert.strictEqual(picA.canvas.h, 512);
const dA = picA.canvas.d;
assert(Buffer.compare(Buffer.from(dA), Buffer.from(picB.canvas.d)) === 0, 'big and small pictures are identical (same full panel, default theme is black M)');
assert(Buffer.compare(Buffer.from(dA), Buffer.from(picC.canvas.d)) === 0, 'old saved theme names (light/dark) fall back to the black M theme');
let allOpaque = true;
for (let i = 3; i < dA.length; i += 4) if (dA[i] !== 255) { allOpaque = false; break; }
assert(allOpaque, 'every pixel of the widget picture is opaque: full-bleed black, no transparent corners');
[[0, 0], [767, 0], [0, 511], [767, 511]].forEach(([x, y]) => {
    const i = (y * 768 + x) * 4;
    assert(dA[i] < 24 && dA[i + 1] < 24 && dA[i + 2] < 24, 'corners are black/near-black at ' + x + ',' + y + ': ' + [dA[i], dA[i + 1], dA[i + 2]].join(','));
});
// tiles really reach the edges on the rendered pixels: the tile body near (x0+6, y0+40) is graphite, not background;
// the slim top strip holds the M stripes (blue and red pixels near the top-left)
const px = (x, y) => { const i = (y * 768 + x) * 4; return [dA[i], dA[i + 1], dA[i + 2]]; };
const topLeftTile = px(2 * 20, 2 * 40);
assert(topLeftTile[0] > 10 && topLeftTile[0] < 60 && topLeftTile[2] > topLeftTile[0], 'tile body starts close to the left/top edge (graphite card): ' + topLeftTile.join(','));
const bottomRightTile = px(2 * 360, 2 * 222);
assert(bottomRightTile[0] > 10 && bottomRightTile[0] < 60, 'tile body reaches close to the right/bottom edge: ' + bottomRightTile.join(','));
let stripeBlue = 0, stripeRed = 0;
for (let y = 2 * 8; y < 2 * 24; y++) for (let x = 2 * 8; x < 2 * 40; x++) {
    const c = px(x, y);
    if (isBlue(c)) stripeBlue++;
    if (isRed(c)) stripeRed++;
}
assert(stripeBlue > 30 && stripeRed > 30, 'M tri-colour stripes are drawn in the top-left accent strip');
const midGap = px(2 * (126), 2 * 80);   // 8 px gap between column 1 and 2
assert(midGap[0] < 24 && midGap[1] < 24 && midGap[2] < 24, 'the gap between tiles shows the black background: ' + midGap.join(','));

/* ---------- 3. boot the real app with demo data on the real recorder ---------- */
const { Recorder } = require(path.join(KIT, 'record'));
const themes = require(path.join(KIT, 'themes'));
const SPEC = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
// the exact picture main.js renderWidget should produce for a given widgetData() result
const expectedPic = (data) => {
    const sc = new ScaledCanvas(384, 256, 2);
    sc.clear([0, 0, 0, 0]);
    W.drawBig(sc, 384, 256, data, { safe: SPEC.startWidget.safe, theme: 'm' });
    return sc.canvas.d;
};
const samePic = (cv, data, msg) => {
    assert(cv && cv.w === 768 && cv.h === 512, 'widget picture is 768x512: ' + msg);
    assert(Buffer.compare(Buffer.from(cv.d), Buffer.from(expectedPic(data))) === 0, msg);
};
const realSetInterval = global.setInterval;
let intervals = [];
global.setInterval = (fn, ms) => { intervals.push({ fn, ms }); return { unref() {} }; };
function mkdirp(d) { if (!fs.existsSync(d)) { mkdirp(path.dirname(d)); fs.mkdirSync(d); } }
function rmdir(d) { if (!fs.existsSync(d)) return; fs.readdirSync(d).forEach((f) => { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) rmdir(p); else fs.unlinkSync(p); }); fs.rmdirSync(d); }
async function boot(dir, over, opts) {
    delete require.cache[path.join(APP, 'main.js')];
    require(path.join(APP, 'main.js'));
    intervals = [];
    const S = {}; SPEC.settings.forEach((s) => { S[s.key] = s.default; }); Object.assign(S, over || {});
    const clicks = {}, texts = []; let frame = null, last = null, tab = null, visCb = null;
    const widget = { active: false, fn: null, fps: 0, cells: {}, changes: [] };
    const live = opts && opts.live;
    const ctx = {
        ui: {
            onClick(n, fn) { clicks[n] = fn; }, text() {}, image: async () => {}, onVisible(fn) { visCb = fn; }, onFocus() {},
            isVisible: () => true, comp: () => null,
        },
        widget: {
            ready: true, active: () => widget.active, instances: () => [],
            onChange(fn) { widget.changes.push(fn); }, onTap() {},
            set(spawnId, cell, value, type) { widget.cells[spawnId + ':' + cell] = { value, type }; return Promise.resolve(); },
            loop(fps, fn) { widget.fps = fps; widget.fn = fn; }, image() {},
        },
        settings: { get: (k) => S[k], set(k, v) { S[k] = v; }, onChange() {}, display: (k) => String(S[k]) },
        log: { info() {}, warn() {}, error() {}, debug() {} }, spec: SPEC, dataDir: dir,
        signals: live ? live.signals : { watch: () => Promise.resolve({ available: false, shutdown: () => Promise.resolve() }), on() {}, onAvailable() {}, proxy: () => Promise.resolve({}), call: () => Promise.resolve({}) },
        onTab(fn) { tab = fn; }, onPanic() {}, hideButton() {}, sheet() { return false; }, onTap() {}, onTouch() {}, onScroll() {}, onLayout() {}, controller: { grab() {}, onInput() {} },
        loop(n, fps, fn) { frame = fn; return { stop() {}, kick() {} }; },
        theme: () => themes.theme(S.theme || 'pulse'),
        canvas: (w, h) => {
            const cv = new Recorder(w, h, { textScale: 1 });
            cv.own = true; cv.chrome = null; cv.place = null;
            const text = cv.text.bind(cv);
            cv.text = (str, ...rest) => { texts.push(String(str)); return text(str, ...rest); };
            last = cv;
            return cv;
        },
    };
    await app.start(ctx);
    const draw = async () => { texts.length = 0; await frame(); return texts.slice(); };
    const go = async (i) => { const r = tab(i); if (r && r.then) await r; };
    return {
        draw, go, clicks, texts, S, intervals, live,
        setVisible(on) { assert(visCb, 'ui.onVisible handler registered'); visCb('MAIN', !!on); },
        press: (n) => { assert(clicks[n], 'handler ' + n); const r = clicks[n](); return r && r.then ? r : null; },
        targets: () => last.targets.map((x) => x.key),
        runTarget: async (key) => { const tg = last.targets.find((x) => x.key === key); assert(tg, 'target ' + key + ' (have ' + last.targets.map((x) => x.key).join(',') + ')'); await tg.run(); },
        widget: {
            setActive(v) { widget.active = !!v; },
            resetCells() { Object.keys(widget.cells).forEach((k) => delete widget.cells[k]); },
            draw: (inst) => widget.fn(inst),
            cells: widget.cells,
            get fps() { return widget.fps; },
        },
    };
}
function clean(t) {
    assert(t.length > 10, 'a page draws text');
    const bad = t.filter((s) => /NaN|undefined|Infinity|\[object /.test(s));
    assert(!bad.length, 'no NaN / undefined / Infinity on screen: ' + bad.slice(0, 8).join(' | '));
}

/** Fake car for the data-layer tests: SOME/IP handlers by interface + a TASU link whose UDS answers the test chooses. */
function liveSignals(o) {
    const opts = o || {}, absent = opts.absent || [], handlers = {}, subs = {}, calls = [];
    const tasu = { listener: null, proxy: {}, available: false };
    const answer = opts.answer || (() => [0x7F, 0x22, 0x31]);
    const signals = {
        watch(iface, instance, hs) {
            if (absent.indexOf(iface) >= 0) {
                if (opts.absentThrows) throw new Error('no SOME/IP config for ' + iface);
                return Promise.reject(new Error('no SOME/IP config for ' + iface));
            }
            handlers[iface] = Object.assign(handlers[iface] || {}, hs);
            subs[iface] = instance;
            return Promise.resolve({ iface, available: true, shutdown: () => Promise.resolve() });
        },
        proxy() { return Promise.resolve(tasu.proxy); },
        on(p, name, fn) { if (name === 'sendTasuResponse') tasu.listener = fn; return Promise.resolve(); },
        onAvailable(p, fn) { fn(true); return Promise.resolve(); },
        call(p, method, req) {
            const target = req.targetAddress, sid = req.serviceID, data = Array.from(req.udsData || []);
            calls.push({ target, sid, data });
            const uds = answer(target, sid, data);
            if (uds) {
                const frame = [0, 0, 0, 0, 0, 0, target, 0, 0].concat(Array.from(uds));
                Promise.resolve().then(() => { if (tasu.listener) tasu.listener({ udsResponse: frame, errorCode: 'NO_ERROR' }); });
            }
            return Promise.resolve('NO_ERROR');
        },
    };
    return { signals, handlers, subs, calls, tasu };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms || 0));
const push = (ls, iface, field, v) => { assert(ls.handlers[iface] && ls.handlers[iface][field], 'no handler for ' + iface + '.' + field); ls.handlers[iface][field](v); };
async function pollNow(b, ms) {
    b.intervals.filter((x) => x.ms === 2500).forEach((x) => x.fn());
    await wait(ms == null ? 450 : ms);
}

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diaghub-'));
    try {
        const b = await boot(dir, { demo: 'on', autoScan: true });
        assert(!Object.keys(b.clicks).some((k) => /CLEAR|RESET|WRITE|DELETE/i.test(k)), 'no write/clear/reset button handlers: ' + Object.keys(b.clicks).join(','));
        assert(b.clicks.BTN_SCAN && b.clicks.BTN_DETAIL && b.clicks.BTN_PAGE && b.clicks.BTN_PREV, 'bar buttons wired');
        let t = await b.draw(); clean(t);
        assert(t.some((s) => s === 'PULSE'), 'brand on overview');
        assert(t.some((s) => /СОСТОЯНИЕ/i.test(s)), 'health ring label');
        assert(t.some((s) => s === 'Обзор' && t.indexOf('Обзор') >= 0), 'russian tabs');
        assert(b.targets().indexOf('ov-scan') >= 0, 'overview scan target');

        await b.go(1); // Faults: auto scan in demo
        await new Promise((r) => setTimeout(r, 120));
        t = await b.draw(); clean(t);
        await new Promise((r) => setTimeout(r, 300));
        t = await b.draw(); clean(t);
        assert(t.some((s) => s === '29EB00'), 'demo scan shows a fault code: ' + t.filter((x) => /^[0-9A-F]{6}$/.test(x)).join(','));
        assert(b.targets().some((k) => /^fault-/.test(k)), 'fault rows are tap targets');
        // на странице списка есть кнопки листания (на реальной машине BTN_PAGE/BTN_PREV скрыты)
        assert(b.targets().indexOf('fault-next') >= 0, 'on-page next-page target exists');
        await b.runTarget('fault-next');
        t = await b.draw(); clean(t);
        assert(t.some((s) => /Стр\. 2 из 2/.test(s)), 'second page of faults is shown: ' + t.filter((x) => /Стр\./.test(x)).join(','));
        await b.runTarget('fault-prev');
        t = await b.draw(); clean(t);
        // нажатие на ошибку открывает полное описание и что она делает
        await b.runTarget('fault-0');
        await new Promise((r) => setTimeout(r, 500));
        t = await b.draw(); clean(t);
        assert(t.some((s) => /ОПИСАНИЕ ОШИБКИ/i.test(s)), 'fault detail page opens');
        assert(t.some((s) => /Радиатор системы рециркуляции|EGR/i.test(s)), 'translated fault description is shown: ' + t.filter((x) => /EGR|Радиатор/i.test(x)).slice(0, 2).join(' | '));
        assert(t.some((s) => /ЧТО ЭТО ЗНАЧИТ/i.test(s)) && t.some((s) => /ЧТО ПРОВЕРИТЬ/i.test(s)), 'explanation section is shown');
        assert(t.some((s) => /Снимок 1/.test(s)), 'fault context shows snapshot record');
        assert(t.some((s) => /Только чтение/.test(s)), 'read-only badge is shown');
        assert(b.targets().indexOf('fault-back') >= 0, 'back-to-list target exists');
        await b.runTarget('fault-back');
        t = await b.draw(); clean(t);
        assert(t.some((s) => /КОДЫ ОШИБОК/i.test(s)), 'back returns to the fault list');

        for (const i of [2, 3, 4]) {
            await b.go(i);
            t = await b.draw(); clean(t);
            assert(t.some((s) => /Обзор|Ошибки|Датчики|Системы|Динамика/.test(s)), 'page ' + i + ' renders');
        }
        // page flip via bar buttons
        await b.go(0);
        await b.press('BTN_PAGE'); t = await b.draw(); clean(t);
        await b.press('BTN_PREV'); t = await b.draw(); clean(t);
        // demo scan on demand
        await b.press('BTN_SCAN');
        await new Promise((r) => setTimeout(r, 120));
        t = await b.draw(); clean(t);

        // real-scan path must stay quiet without a link: demo off, no signals; scanner should fall back or report no units, never crash
        const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'diaghub-'));
        const b2 = await boot(dir2, { demo: 'off', autoScan: false });
        await b2.go(2); t = await b2.draw(); clean(t);
        assert(t.some((s) => /Ожидание данных/i.test(s)) || t.some((s) => /--/.test(s)), 'empty live page is graceful');

        // home-screen widget: unmasked BasicWidget layout, picture on both sizes, demo and no-data paths
        assert(SPEC.startWidget && SPEC.startWidget.layout === 'LT_Table_BasicWidget', 'startWidget uses BMW BasicWidget (plain LT_Label_WidgetBackground, no shadow_content): ' + (SPEC.startWidget && SPEC.startWidget.layout));
        assert(SPEC.startWidget.layout !== 'LT_Table_OnlineApps_DriveRecorderWidget' && SPEC.startWidget.image !== 'BackgroundImage1', 'the masked Drive Recorder layout / BackgroundImage1 cell is not used');
        assert(['ErrorInfo', 'ProgressbarVisible', 'Progress', 'TextRecordings', 'TextCam', 'TimeElapsed', 'TimeRemaining'].every((k) => !(k in SPEC.startWidget.cells)), 'no Drive Recorder cells are sent to the BasicWidget layout');
        assert.strictEqual(SPEC.startWidget.image, 'BackgroundImage_Big', 'big picture cell');
        assert.strictEqual(SPEC.startWidget.imageSmall, 'BackgroundImage_Small', 'small picture cell');
        assert(SPEC.startWidget.scale === 2 && SPEC.startWidget.size[0] === 384 && SPEC.startWidget.size[1] === 256, 'widget picture is 384x256 at 2x');
        assert.strictEqual(SPEC.startWidget.cells.background[0], false, 'native HMI widget background/scrim is off');
        const wtSet = SPEC.settings.find((s) => s.key === 'widgetTheme');
        assert(wtSet && wtSet.default === 'm' && wtSet.options.length === 1 && wtSet.options[0][0] === 'm', 'widgetTheme setting defaults to the black BMW M theme: ' + JSON.stringify(wtSet));
        assert(SPEC.startWidget.safe[0] <= 0.03 && SPEC.startWidget.safe[1] <= 0.04, 'widget picture uses modest safe margins so the tiles fill it: ' + SPEC.startWidget.safe.join(','));
        ['Title', 'InfoText1strow', 'InfoText2ndtrow', 'InfoText3rdrow'].forEach((k) => {
            assert(SPEC.startWidget.cells[k] && SPEC.startWidget.cells[k][0] === '', 'BasicWidget text cell ' + k + ' stays empty');
        });
        const mguSrc = fs.readFileSync(path.join(KIT, 'mgu.js'), 'utf8');
        assert(/_pictureCell/.test(mguSrc) && /imageSmall/.test(mguSrc), 'widget runtime writes the small picture to startWidget.imageSmall');
        b.widget.setActive(true);
        b.widget.resetCells();
        let wSmall = await b.widget.draw({ spawnId: 1, big: false, visible: true });
        assert(wSmall && wSmall.w === 768 && wSmall.h === 512, 'small widget is drawn as a 768x512 picture');
        assert(wSmall.d.some((x) => x > 0), 'small widget draws a picture');
        assert.strictEqual(wSmall.d[3], 255, 'small widget picture is opaque');
        assert(wSmall.d[0] < 24 && wSmall.d[1] < 24 && wSmall.d[2] < 24, 'small widget default palette is black BMW M: ' + [wSmall.d[0], wSmall.d[1], wSmall.d[2]].join(','));
        const brSmall = ((512 - 1) * 768 + 767) * 4;
        assert(wSmall.d[brSmall + 3] === 255 && wSmall.d[brSmall] < 24 && wSmall.d[brSmall + 1] < 24 && wSmall.d[brSmall + 2] < 24, 'small widget is black and opaque all the way to the bottom-right corner');
        const cell = (spawn, name) => b.widget.cells[spawn + ':' + name] && b.widget.cells[spawn + ':' + name].value;
        assert.strictEqual(cell(1, 'Title'), '', 'small widget keeps the BasicWidget title empty: the picture carries the content');
        assert.strictEqual(cell(1, 'InfoText1strow'), '', 'small widget keeps BasicWidget info row 1 empty');
        assert.strictEqual(cell(1, 'InfoText2ndtrow'), '', 'small widget keeps BasicWidget info row 2 empty');
        assert.strictEqual(cell(1, 'InfoText3rdrow'), '', 'small widget keeps BasicWidget info row 3 empty');
        assert.strictEqual(cell(1, 'background'), false, 'small widget explicitly turns the native background off');
        assert.strictEqual(cell(1, 'TextRecordings'), undefined, 'no Drive Recorder text cells are sent');
        const big = await b.widget.draw({ spawnId: 2, big: true, visible: true });
        assert(big && big.w === 768 && big.h === 512, 'big widget is 768x512 pixels');
        assert(big.d.some((x) => x > 0), 'big widget draws a picture');
        assert.strictEqual(big.d[3], 255, 'big widget has its own opaque full-bleed panel; native HMI background is off');
        assert(big.d[0] < 24 && big.d[1] < 24 && big.d[2] < 24, 'big widget default palette is black BMW M: ' + [big.d[0], big.d[1], big.d[2]].join(','));
        const brBig = ((512 - 1) * 768 + 767) * 4;
        assert(big.d[brBig + 3] === 255 && big.d[brBig] < 24 && big.d[brBig + 1] < 24 && big.d[brBig + 2] < 24, 'big widget is black and opaque all the way to the bottom-right corner');
        assert.strictEqual(cell(2, 'Title'), '', 'big widget hides the HMI title');
        assert.strictEqual(cell(2, 'InfoText1strow'), '', 'big widget keeps the HMI info row empty');
        assert.strictEqual(cell(2, 'background'), false, 'placed widget explicitly turns the native background off');
        assert.strictEqual(b.widget.fps, 4, 'widget redraw rate');

        // without demo and without a scan: graceful dashes, no invented values
        b2.widget.setActive(true);
        b2.widget.resetCells();
        const wSmall2 = await b2.widget.draw({ spawnId: 1, big: false, visible: true });
        assert(wSmall2 && wSmall2.w === 768 && wSmall2.h === 512 && wSmall2.d.some((x) => x > 0), 'small widget draws without vehicle data');
        const nullData = { coolant: null, oil: null, gearbox: null, batteryPct: null, powerHp: null, torqueNm: null, temp: (v) => v, tempU: '°C', demo: false };
        samePic(wSmall2, nullData, 'no-data widget shows -- for all six tiles (hp, torque, battery and three temperatures), no invented values');
        const cell2 = (spawn, name) => b2.widget.cells[spawn + ':' + name] && b2.widget.cells[spawn + ':' + name].value;
        assert.strictEqual(cell2(1, 'Title'), '', 'small widget title stays empty without data');
        assert.strictEqual(cell2(1, 'InfoText1strow'), '', 'small widget info rows stay empty without data');
        assert.strictEqual(cell2(1, 'background'), false, 'small widget background stays off without data');
        const big2 = await b2.widget.draw({ spawnId: 2, big: true, visible: true });
        assert(big2 && big2.w === 768 && big2.h === 512 && big2.d.some((x) => x > 0), 'big widget draws without vehicle data');
        try { rmdir(dir2); } catch (e) { /* ignore */ }

        /* ---------- 4. data-layer regressions: 12 V battery charge + gearbox oil temperature ---------- */
        const realNow = Date.now;
        let clock = 1790000000000;
        Date.now = () => clock;
        const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'diaghub-'));
        let dir4 = null;
        try {
            const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
            // 4a. telemetry: real 0..100 only; null / 255 never becomes 0 % and 255 clears the old value;
            //     an optional interface missing from the unit's catalog (watch rejects or throws) must not block the rest.
            const { Telemetry } = require(path.join(APP, 'telemetry.js'));
            const tl = liveSignals({ absent: ['de.bmw.infrastructure.analytics.BasicDataSet'] });
            const tel = new Telemetry({ signals: tl.signals, log: silentLog, settings: { get() { return undefined; } } });
            await tel.start();
            assert.strictEqual(tl.subs['de.bmw.infotainment.vehicle.CDS'], '1', 'CDS watched on instance 1');
            assert(!tl.subs['de.bmw.infrastructure.analytics.BasicDataSet'], 'absent BasicDataSet is not subscribed');
            assert(tl.handlers['de.bmw.infotainment.vehicle.CDS'], 'CDS handlers are still registered');
            push(tl, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 78 });
            assert.strictEqual(tel.get('batteryPct'), 78);
            push(tl, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 0 });
            assert.strictEqual(tel.get('batteryPct'), 0, 'a real 0 % is kept');
            push(tl, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 255 });
            assert.strictEqual(tel.get('batteryPct'), null, '255 = none clears the old value');
            push(tl, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 78 });
            push(tl, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', null);
            assert.strictEqual(tel.get('batteryPct'), 78, 'a null payload never turns into 0 %');
            push(tl, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: null });
            assert.strictEqual(tel.get('batteryPct'), null, 'null field clears instead of showing 0 %');
            push(tl, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 101 });
            assert.strictEqual(tel.get('batteryPct'), null, 'out-of-range 101 is not a charge');

            const tl2 = liveSignals({});
            const tel2 = new Telemetry({ signals: tl2.signals, log: silentLog, settings: { get() { return undefined; } } });
            await tel2.start();
            push(tl2, 'de.bmw.infrastructure.analytics.BasicDataSet', 'basicDataSet', { valueTemperatureTransmissionOil: 100 });
            assert.strictEqual(tel2.get('gearbox'), 52, 'BasicDataSet oil: raw - 48');
            push(tl2, 'de.bmw.infrastructure.analytics.BasicDataSet', 'basicDataSet', { valueTemperatureTransmissionOil: 10 });
            assert.strictEqual(tel2.get('gearbox'), -38, 'BasicDataSet oil: 10 - 48');
            push(tl2, 'de.bmw.infrastructure.analytics.BasicDataSet', 'basicDataSet', { valueTemperatureTransmissionOil: 1 });
            assert.strictEqual(tel2.get('gearbox'), null, 'below -40 C is not plausible');
            push(tl2, 'de.bmw.infrastructure.analytics.BasicDataSet', 'basicDataSet', { valueTemperatureTransmissionOil: 255 });
            assert.strictEqual(tel2.get('gearbox'), null, '255 = none clears the gearbox value');

            const tl3 = liveSignals({ absent: ['de.bmw.infrastructure.analytics.BasicDataSet'], absentThrows: true });
            const tel3 = new Telemetry({ signals: tl3.signals, log: silentLog, settings: { get() { return undefined; } } });
            await tel3.start();
            assert(tl3.handlers['de.bmw.infotainment.vehicle.CDS'], 'a watch that throws synchronously must not stop the rest');
            assert(tl3.subs['de.bmw.infotainment.vehicle.CDS'] === '1');

            // 4b. real app: CDS.statusBattery2 is the charge and is sent on change only (kept 30 min);
            //     gearbox comes from EGS 0x18 DID 6000 (deg C + 40); DME 56F0 -> NRC 31; DME 40AD is cell data, never %.
            const ls = liveSignals({
                absent: ['de.bmw.infrastructure.analytics.BasicDataSet'],
                answer: (target, sid, data) => {
                    if (sid === 0x22) {
                        const did = (data[0] << 8) | data[1];
                        if (target === 0x18 && did === 0x6000) return [0x62, 0x60, 0x00, 0x43];        // 0x43 - 40 = 27 C
                        if (target === 0x18 && did === 0xDA12) return [0x7F, 0x22, 0x31];
                        if (target === 0x12 && did === 0x56F0) return [0x7F, 0x22, 0x31];
                        if (target === 0x12 && did === 0x40AD) return [0x62, 0x40, 0xAD, 0x3E, 0x05, 0x4E, 0x05, 0x4C, 0x05, 0x59, 0x05, 0x52, 0x05, 0x54, 0x05, 0x00, 0x01, 0x00, 0x0A, 0x00, 0x08, 0x00, 0x14, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00];
                        return [0x7F, 0x22, 0x31];
                    }
                    if (sid === 0x01) return [0x7F, 0x01, 0x11];
                    return [0x7F, sid, 0x11];
                },
            });
            const b3 = await boot(dir3, { demo: 'off', autoScan: false }, { live: ls });
            await wait(10);
            push(ls, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 78 });
            // The small widget is a picture on the BasicWidget layout now, so the value checks go through
            // the app's own pages (the same val()/fresh() data path as widgetData); the widget picture
            // itself is checked below as an image.
            const batteryText = async () => {
                const t = await b3.draw(); const i = t.indexOf('АКБ 12 В');
                assert(i >= 0, 'overview battery tile label'); return t[i + 1];
            };
            const gearboxText = async () => {
                const t = await b3.draw(); const i = t.indexOf('Масло АКПП');
                assert(i >= 0, 'systems gearbox row'); return t[i + 1];
            };
            assert.strictEqual(await batteryText(), '78', 'CDS statusBattery2 is the charge: overview shows 78');
            b3.widget.setActive(true); b3.widget.resetCells();
            const w0 = await b3.widget.draw({ spawnId: 1, big: false, visible: true });
            assert(w0 && w0.d.some((x) => x > 0), 'small widget picture draws with live data');
            await pollNow(b3);
            const asked = (target, did) => ls.calls.some((c) => c.sid === 0x22 && c.target === target && ((c.data[0] << 8) | c.data[1]) === did);
            assert(!asked(0x12, 0x40AD), 'DME 40AD must not be read/parsed as battery %');
            assert(asked(0x18, 0x6000), 'EGS 6000 is read for gearbox oil');
            assert(!asked(0x12, 0x56F0), 'DME 56F0 is not asked while the CDS charge is valid');
            await b3.go(3);
            assert.strictEqual(await gearboxText(), '27 °C', 'EGS 6000: raw 0x43 - 40 = 27 C');
            // 25 s later: the on-change CDS charge is kept (not "--" after 15 s) and the fallback gearbox is refreshed (~20 s cadence)
            clock += 25000;
            await pollNow(b3);
            assert.strictEqual(await gearboxText(), '27 °C', 'fallback gearbox refreshed');
            // gearbox hold: 2 min without a successful refresh — no blink to "--" while the EGS pauses between polls
            clock += 12000;
            assert.strictEqual(await gearboxText(), '27 °C', 'fallback gearbox shown 12 s after the last read');
            clock += 13000;
            assert.strictEqual(await gearboxText(), '27 °C', 'fallback gearbox is held (25 s without a poll: still shown, no blink to --)');
            clock += 96000;     // t = 146 s, last successful read at t = 25 s → 121 s > 120 s hold
            assert.strictEqual(await gearboxText(), '-- °C', 'gearbox older than its 120 s hold window is not shown as fresh');
            await pollNow(b3);
            assert.strictEqual(await gearboxText(), '27 °C', 'fallback brings the gearbox value back');
            await b3.go(0);
            assert.strictEqual(await batteryText(), '78', 'CDS charge kept past 15 s');
            // 255 = none clears the charge at once; a 31-minute-old kept signal expires
            push(ls, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 255 });
            assert.strictEqual(await batteryText(), '--', '255 clears the CDS charge');
            push(ls, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 64 });
            assert.strictEqual(await batteryText(), '64', '64 % is shown again');
            clock += 31 * 60000;
            assert.strictEqual(await batteryText(), '--', 'a 31-minute-old CDS signal is not fresh');
            const big3 = await b3.widget.draw({ spawnId: 2, big: true, visible: true });
            assert(big3 && big3.d.some((x) => x > 0), 'big widget draws with live data');
            clean(await b3.draw());
            await b3.go(3); clean(await b3.draw());

            // 4c. other car: no CDS charge value; DME 56F0 signed % (84) fills it; EGS 6000 refused -> DA12 raw 0x78 = 72 C;
            //     imperial units convert C -> F on the page; a later CDS value wins; signed-negative 56F0 is rejected (not 254 %).
            dir4 = fs.mkdtempSync(path.join(os.tmpdir(), 'diaghub-'));
            let socReply = [0x62, 0x56, 0xF0, 0x54];
            const ls4 = liveSignals({
                absent: ['de.bmw.infrastructure.analytics.BasicDataSet'],
                answer: (target, sid, data) => {
                    if (sid === 0x22) {
                        const did = (data[0] << 8) | data[1];
                        if (target === 0x12 && did === 0x56F0) return socReply;
                        if (target === 0x18 && did === 0x6000) return [0x7F, 0x22, 0x31];
                        if (target === 0x18 && did === 0xDA12) return [0x62, 0xDA, 0x12, 0x78];      // 120 - 48 = 72 C
                        return [0x7F, 0x22, 0x31];
                    }
                    if (sid === 0x01) return [0x7F, 0x01, 0x11];
                    return [0x7F, sid, 0x11];
                },
            });
            const b4 = await boot(dir4, { demo: 'off', autoScan: false, units: 'imperial' }, { live: ls4 });
            await wait(10);
            const battery4 = async () => {
                const t = await b4.draw(); const i = t.indexOf('АКБ 12 В');
                assert(i >= 0, 'overview battery tile label'); return t[i + 1];
            };
            const gearbox4 = async () => {
                const t = await b4.draw(); const i = t.indexOf('Масло АКПП');
                assert(i >= 0, 'systems gearbox row'); return t[i + 1];
            };
            b4.widget.setActive(true); b4.widget.resetCells();
            await pollNow(b4);
            assert.strictEqual(await battery4(), '84', '56F0 signed % fallback: 84');
            const w4 = await b4.widget.draw({ spawnId: 1, big: false, visible: true });
            assert(w4 && w4.d.some((x) => x > 0), 'small widget picture draws with fallback data');
            await b4.go(3);
            assert.strictEqual(await gearbox4(), '162 °F', 'DA12 72 C -> 162 F');
            await b4.go(0);
            push(ls4, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 77 });
            assert.strictEqual(await battery4(), '77', 'fresh CDS charge wins over fallback');
            // CDS 255 = none clears the CDS value; the last valid 56F0 fallback stays held within its 30 min hold window
            clock += 25000;
            push(ls4, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 255 });
            assert.strictEqual(await battery4(), '84', 'CDS 255 clears CDS, last valid 56F0 fallback is held (30 min, no blink to --)');
            await b4.go(3);
            assert.strictEqual(await gearbox4(), '162 °F', 'gearbox held between refreshes');
            await pollNow(b4);                          // t = 25 s: let the poll started by go(3) finish
            assert.strictEqual(await gearbox4(), '162 °F', 'gearbox still shown');
            // 56F0 is re-read once per 60 s; a garbage signed reply (-2) is rejected and never becomes 254 % or 0 %
            clock += 36000;                             // t = 61 s
            socReply = [0x62, 0x56, 0xF0, 0xFE];        // -2 signed
            ls4.calls.length = 0;
            await pollNow(b4);
            assert(ls4.calls.some((c) => c.sid === 0x22 && c.target === 0x12 && ((c.data[0] << 8) | c.data[1]) === 0x56F0), '56F0 re-read after its 60 s refresh interval');
            assert.strictEqual(await gearbox4(), '162 °F', 'gearbox refreshed on the same poll');
            await b4.go(0);
            assert.strictEqual(await battery4(), '84', 'signed -2 from 56F0 is rejected and does not overwrite the last valid value (not 254 %, not 0 %)');
            clock += 31 * 60000;                        // 31 min without any valid refresh
            assert.strictEqual(await battery4(), '--', 'a 31-minute-old fallback charge is not shown as fresh');
        } finally {
            Date.now = realNow;
            try { rmdir(dir3); } catch (e) { /* ignore */ }
            if (dir4) try { rmdir(dir4); } catch (e) { /* ignore */ }
        }

        /* ---------- 4d. widget hp / torque: torque * rpm / 9549 * 1.35962, null -> --, rpm fallback when only the widget is shown ---------- */
        const dir5 = fs.mkdtempSync(path.join(os.tmpdir(), 'diaghub-'));
        const dir6 = fs.mkdtempSync(path.join(os.tmpdir(), 'diaghub-'));
        try {
            const expectHp = (450 * 3000 / 9549) * 1.35962;       // 450 N·m at 3000 rpm -> 141.38 kW -> ~192.2 hp
            assert(Math.abs(expectHp - 192.2) < 0.1, 'sanity: 450 N·m at 3000 rpm is ~192 hp, got ' + expectHp);
            const ls5 = liveSignals({ answer: (target, sid) => (sid === 0x01 ? [0x7F, 0x01, 0x11] : [0x7F, sid, 0x31]) });
            const b5 = await boot(dir5, { demo: 'off', autoScan: false }, { live: ls5 });
            await wait(10);
            push(ls5, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 78 });
            push(ls5, 'de.bmw.infotainment.vehicle.CDS', 'statusEngineTemperature', { temperatureEngineDrive: 90 + 48, temperatureEngineOilDrive: 100 + 48 });
            push(ls5, 'de.bmw.infotainment.drivingexcitement.FES', 'statusActualValueTorque2', { actualValueTorqueCrankshaft: 2947 });   // 2947 * 0.5 - 1023.5 = 450 N·m
            b5.widget.setActive(true); b5.widget.resetCells();
            // torque without rpm: Л.С. shows --, Н/М shows 450
            const w5a = await b5.widget.draw({ spawnId: 1, big: false, visible: true });
            samePic(w5a, { coolant: 90, oil: 100, gearbox: null, batteryPct: 78, powerHp: null, torqueNm: 450, temp: (v) => v, tempU: '°C', demo: false }, 'widget shows 450 N·m and -- hp while rpm is missing');
            push(ls5, 'de.bmw.infotainment.vehicle.CDS', 'statusEngineSpeed2', { actualValueRPMEngineCrankshaft: 12000 });      // 12000 * 0.25 = 3000 rpm
            const w5b = await b5.widget.draw({ spawnId: 1, big: true, visible: true });
            samePic(w5b, { coolant: 90, oil: 100, gearbox: null, batteryPct: 78, powerHp: expectHp, torqueNm: 450, temp: (v) => v, tempU: '°C', demo: false }, 'widget picture carries torque 450 N·m and hp = 450 * 3000 / 9549 * 1.35962 (~192) from live torque + rpm');
            // same data in imperial units: the picture only differs in the °F temperature digits; hp / torque stay metric
            b5.S.units = 'imperial';
            const w5c = await b5.widget.draw({ spawnId: 2, big: true, visible: true });
            samePic(w5c, { coolant: 90, oil: 100, gearbox: null, batteryPct: 78, powerHp: expectHp, torqueNm: 450, temp: (v) => v * 9 / 5 + 32, tempU: '°F', demo: false }, 'imperial settings keep hp (192) and torque (450) metric and only convert the temperatures');
            b5.S.units = 'metric';

            // app page hidden (visible=false), only the home-screen widget active, no SOME/IP rpm:
            // pollFallback must read OBD rpm (PID 0C, read-only) so hp can recover; speed PID 0D is not read for the widget
            const ls6 = liveSignals({
                answer: (target, sid, data) => {
                    if (sid === 0x01) {
                        if (data[0] === 0x0C && target === 0x12) return [0x41, 0x0C, 0x2E, 0xE0];     // ((0x2E << 8) | 0xE0) / 4 = 3000 rpm
                        return [0x7F, 0x01, 0x11];
                    }
                    return [0x7F, sid, 0x31];
                },
            });
            const b6 = await boot(dir6, { demo: 'off', autoScan: false }, { live: ls6 });
            await wait(10);
            push(ls6, 'de.bmw.infotainment.drivingexcitement.FES', 'statusActualValueTorque2', { actualValueTorqueCrankshaft: 2947 });
            b6.setVisible(false);                    // the app page is closed; the widget is still on the home screen
            b6.widget.setActive(true); b6.widget.resetCells();
            ls6.calls.length = 0;
            const w6a = await b6.widget.draw({ spawnId: 1, big: false, visible: true });
            samePic(w6a, { coolant: null, oil: null, gearbox: null, batteryPct: null, powerHp: null, torqueNm: 450, temp: (v) => v, tempU: '°C', demo: false }, 'before the fallback poll: 450 N·m, -- hp');
            await pollNow(b6);
            const obdPid = (pid) => ls6.calls.some((c) => c.sid === 0x01 && c.target === 0x12 && c.data.length === 1 && c.data[0] === pid);
            assert(obdPid(0x0C), 'with only the widget shown, pollFallback reads rpm over OBD (PID 0C, read-only)');
            assert(!obdPid(0x0D), 'widget-only rpm fallback does not read speed (PID 0D belongs to the live page)');
            assert(ls6.calls.every((c) => c.sid === 0x01 || c.sid === 0x22 || c.sid === 0x19), 'widget fallback uses read-only services only');
            const w6b = await b6.widget.draw({ spawnId: 1, big: false, visible: true });
            samePic(w6b, { coolant: null, oil: null, gearbox: null, batteryPct: null, powerHp: expectHp, torqueNm: 450, temp: (v) => v, tempU: '°C', demo: false }, 'after the fallback poll: hp appears from torque + OBD rpm even with the app page closed');
            // and when the widget is no longer shown, the rpm fallback is not polled any more
            b6.widget.setActive(false);
            ls6.calls.length = 0;
            await pollNow(b6);
            assert(!ls6.calls.some((c) => c.sid === 0x01), 'no OBD fallback when neither the app page nor the widget is shown');
        } finally {
            try { rmdir(dir5); } catch (e) { /* ignore */ }
            try { rmdir(dir6); } catch (e) { /* ignore */ }
        }

        /* ---------- 4e. telemetry: getter polling (pollMs), formula constants, torque filter, garbage rejection ---------- */
        {
            const { Telemetry, TorqueFilter, POLL_MS, CDS_COOLANT, CDS_OIL, CDS_BATTERY } = require(path.join(APP, 'telemetry.js'));
            const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
            const optsSeen = {}, hsSeen = {};
            const fakeSig = {
                watch(iface, inst, hs, log, opts) { optsSeen[iface] = opts; hsSeen[iface] = hs; return Promise.resolve({ iface, available: true, shutdown: () => Promise.resolve() }); },
            };
            const tel = new Telemetry({ signals: fakeSig, log: silentLog, settings: { get() { return undefined; } } });
            await tel.start();
            const CDSI = 'de.bmw.infotainment.vehicle.CDS', FESI = 'de.bmw.infotainment.drivingexcitement.FES', V2I = 'de.bmw.infotainment.vehicle.Vehicle2';
            const ENVI = 'de.bmw.infrastructure.EnvironmentalInformation', BASICI = 'de.bmw.infrastructure.analytics.BasicDataSet';
            [CDSI, FESI, V2I].forEach((k) => assert(optsSeen[k] && optsSeen[k].pollMs >= 2000 && optsSeen[k].pollMs <= 3000, k + ': getter pollMs 2000–3000 мс: ' + JSON.stringify(optsSeen[k])));
            assert(!optsSeen[ENVI] || !optsSeen[ENVI].pollMs, 'ENV.ExteriorTemperature без getter — без pollMs');
            assert(!optsSeen[BASICI] || !optsSeen[BASICI].pollMs, 'BasicDataSet без getter — без pollMs');
            assert.deepStrictEqual(POLL_MS, { cds: 2500, fes: 2500, v2: 2500 }, 'getter polling every 2.5 s');
            assert.deepStrictEqual(CDS_COOLANT, { k: 1, o: -48, bad: [255], lim: [-40, 160] }, 'ОЖ: raw − 48, 255 = нет значения');
            assert.deepStrictEqual(CDS_OIL, { k: 1, o: -48, bad: [255], lim: [-40, 170] }, 'масло ДВС CDS: raw − 48, 255 = нет значения');
            assert.deepStrictEqual(CDS_BATTERY, { lim: [0, 100] }, 'АКБ: 0..100 %');
            const feed = (iface, field, v) => hsSeen[iface][field](v);
            feed(CDSI, 'statusBattery2', { conditionBatteryChargingCondition: 0 });
            assert.strictEqual(tel.get('batteryPct'), 0, '0 % — валидный заряд');
            feed(CDSI, 'statusBattery2', { conditionBatteryChargingCondition: 255 });
            assert.strictEqual(tel.get('batteryPct'), null, '255 = нет значения → очистка');
            feed(CDSI, 'statusEngineTemperature', { temperatureEngineDrive: 90 + 48, temperatureEngineOilDrive: 100 + 48 });
            assert.strictEqual(tel.get('coolant'), 90); assert.strictEqual(tel.get('oil'), 100);
            feed(CDSI, 'statusEngineTemperature', { temperatureEngineDrive: 255, temperatureEngineOilDrive: 255 });
            assert.strictEqual(tel.get('coolant'), 90, '255 ОЖ не затирает последнее хорошее значение');
            assert.strictEqual(tel.get('oil'), 100, '255 масла не затирает последнее хорошее значение');
            feed(CDSI, 'statusEngineTemperature', { temperatureEngineDrive: 250, temperatureEngineOilDrive: 0 });   // 202 °C / −48 °C — вне диапазона
            assert.strictEqual(tel.get('coolant'), 90, '202 °C вне диапазона отвергнуто');
            assert.strictEqual(tel.get('oil'), 100, '−48 °C вне диапазона отвергнуто');
            feed(CDSI, 'statusEngineSpeed2', { actualValueRPMEngineCrankshaft: 12000 });   // 3000 rpm
            feed(CDSI, 'statusEngineSpeed2', { actualValueRPMEngineCrankshaft: 65535 });   // invalid
            assert.strictEqual(tel.get('rpm'), 3000, '65535 rpm не затирает 3000');
            feed(CDSI, 'statusEngineSpeed2', { actualValueRPMEngineCrankshaft: 0 });
            assert.strictEqual(tel.get('rpm'), 0, '0 об/мин — валидное значение');
            feed(FESI, 'statusActualValueTorque2', { actualValueTorqueCrankshaft: 2947 });   // 450 Н·м
            assert.strictEqual(tel.get('torque'), 450, 'первый семпл момента — 450 Н·м без задержки');
            feed(FESI, 'statusActualValueTorque2', { actualValueTorqueCrankshaft: 4095 });   // invalid
            assert.strictEqual(tel.get('torque'), 450, '4095 (invalid) не затирает момент');
            const tf = new TorqueFilter();
            assert.strictEqual(tf.push(450, 0), 450, 'первый семпл проходит без сглаживания');
            assert.strictEqual(tf.push(450, 100), 450);
            assert(tf.push(1200, 200) < 500, 'одиночный выброс 1200 Н·м подавлен медианой 3');
            assert.strictEqual(tf.push(450, 300), 450, 'после выброса значение возвращается к 450');
            assert.strictEqual(tf.push(null, 400), null); assert.strictEqual(tf.push(NaN, 400), null);
            assert(Math.abs(tf.ema - 450) < 1e-9, 'мусор не меняет фильтр');
            for (let i = 0; i < 4; i++) tf.push(450, 500 + i * 100);
            let step = 0; for (let i = 0; i < 4; i++) step = tf.push(1000, 1000 + i * 100);
            assert(step > 900, 'реальный перепад 450 → 1000 Н·м проходит через фильтр: ' + step);
            assert.strictEqual(new TorqueFilter().push(0, 0), 0, 'нулевой момент — валидный 0');
            const tr = new TorqueFilter(); tr.push(50, 0); tr.push(50, 100);
            assert.strictEqual(tr.push(80, 5000), 80, 'после паузы > 2 с фильтр сбрасывается на новый семпл');
        }

        const withClock = async (start, fn) => {
            const realNow = Date.now;
            let clock = start;
            Date.now = () => clock;
            try { return await fn((ms) => { clock += ms; }); }
            finally { Date.now = realNow; }
        };
        const OBD1 = 'de.bmw.infotainment.vehicle.CDS', FES1 = 'de.bmw.infotainment.drivingexcitement.FES', ENV1 = 'de.bmw.infrastructure.EnvironmentalInformation';

        /* ---------- 4f. cold start at −10 °C, widget on the home screen, app page hidden: OBD 5C NRC 0x12 does not
         * block OBD 0C/05; 56F0 has its own cooldown; CDS battery 255 → --, 78 → 78 % kept 30 min; gearbox refresh/hold ---------- */
        await withClock(1791000000000, async (advance) => {
            const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'diaghub-'));
            const lsC = liveSignals({
                absent: ['de.bmw.infrastructure.analytics.BasicDataSet'],
                answer: (target, sid, data) => {
                    if (sid === 0x01) {
                        if (target === 0x12 && data[0] === 0x0C) return [0x41, 0x0C, 0x2E, 0xE0];   // 3000 rpm
                        if (target === 0x12 && data[0] === 0x05) return [0x41, 0x05, 0x5F];         // 95 − 40 = 55 °C
                        if (target === 0x12 && data[0] === 0x5C) return [0x7F, 0x01, 0x12];         // oil temp PID not supported
                        return [0x7F, 0x01, 0x11];
                    }
                    if (sid === 0x22) {
                        const did = (data[0] << 8) | data[1];
                        if (target === 0x18 && did === 0x6000) return [0x62, 0x60, 0x00, 0x43];     // 0x43 − 40 = 27 °C
                        if (target === 0x12 && did === 0x56F0) return [0x7F, 0x22, 0x31];           // not supported on this DME
                        return [0x7F, 0x22, 0x31];
                    }
                    return [0x7F, sid, 0x11];
                },
            });
            try {
                const bC = await boot(dirC, { demo: 'off', autoScan: false }, { live: lsC });
                await wait(10);
                const obdPid = (pid) => lsC.calls.filter((c) => c.sid === 0x01 && c.target === 0x12 && c.data.length === 1 && c.data[0] === pid).length;
                const didCalled = (target, did) => lsC.calls.filter((c) => c.sid === 0x22 && c.target === target && ((c.data[0] << 8) | c.data[1]) === did).length;
                const expectHp = (450 * 3000 / 9549) * 1.35962;
                const pic = async (exp, msg) => { const w = await bC.widget.draw({ spawnId: 1, big: false, visible: true }); samePic(w, Object.assign({ temp: (v) => v, tempU: '°C', demo: false }, exp), msg); };
                push(lsC, ENV1, 'ExteriorTemperature', { temperatureExterior: 60 });   // 60 × 0.5 − 40 = −10 °C
                push(lsC, OBD1, 'statusBattery2', { conditionBatteryChargingCondition: 255 });
                push(lsC, FES1, 'statusActualValueTorque2', { actualValueTorqueCrankshaft: 2947 });   // 450 Н·м
                bC.setVisible(false);                    // the app is closed; only the home-screen widget is shown
                bC.widget.setActive(true); bC.widget.resetCells();
                await pic({ coolant: null, oil: null, gearbox: null, batteryPct: null, powerHp: null, torqueNm: 450 }, 'cold start, CDS battery 255, no polls yet: -- for battery, temps, gearbox and hp; torque 450');
                await pollNow(bC);
                assert.strictEqual(obdPid(0x0C), 1, 'OBD 0C (rpm) read once');
                assert.strictEqual(obdPid(0x05), 1, 'OBD 05 (coolant) read once');
                assert.strictEqual(obdPid(0x5C), 1, 'OBD 5C (oil) tried once');
                assert.strictEqual(didCalled(0x18, 0x6000), 1, 'EGS 6000 read once');
                assert.strictEqual(didCalled(0x12, 0x56F0), 1, 'DME 56F0 tried once');
                await pic({ coolant: 55, oil: null, gearbox: 27, batteryPct: null, powerHp: expectHp, torqueNm: 450 }, 'OBD 5C NRC 0x12 does not block rpm/coolant: hp, ОЖ 55 °C, АКПП 27 °C; oil + battery honestly --');
                // 5 s later: rpm re-read (fb window 2 s), 5C is NOT re-asked (unsupported PID remembered), 05 not yet due
                advance(5000); lsC.calls.length = 0;
                await pollNow(bC);
                assert.strictEqual(obdPid(0x0C), 1, '5 s later: OBD 0C is read again — 5C NRC did not block other PIDs');
                assert.strictEqual(obdPid(0x5C), 0, 'unsupported PID 5C is not polled again');
                assert.strictEqual(obdPid(0x05), 0, 'OBD 05 keeps its 10 s refresh interval');
                assert.strictEqual(didCalled(0x18, 0x6000), 0, 'gearbox keeps its 20 s refresh interval');
                await pic({ coolant: 55, oil: null, gearbox: 27, batteryPct: null, powerHp: expectHp, torqueNm: 450 }, 'no blink 5 s later: values and hp stay');
                // 11 s: coolant OBD 05 refreshed, 5C still not polled
                advance(6000); lsC.calls.length = 0;
                await pollNow(bC);
                assert.strictEqual(obdPid(0x0C), 1, 'OBD 0C read at 11 s');
                assert.strictEqual(obdPid(0x05), 1, 'OBD 05 refreshed at 11 s');
                assert.strictEqual(obdPid(0x5C), 0, 'PID 5C still not polled (long unsupported mark)');
                // 26 s: gearbox refreshed by EGS 6000, 5C still silent, 56F0 not before its 5 min cooldown
                advance(15000); lsC.calls.length = 0;
                push(lsC, FES1, 'statusActualValueTorque2', { actualValueTorqueCrankshaft: 2947 });   // refresh torque (same 450 N·m sample)
                await pollNow(bC);
                assert.strictEqual(didCalled(0x18, 0x6000), 1, 'EGS 6000 refreshed at ~26 s');
                assert.strictEqual(obdPid(0x5C), 0, 'PID 5C never polled again');
                assert.strictEqual(didCalled(0x12, 0x56F0), 0, '56F0 stays quiet during its 5 min cooldown');
                await pic({ coolant: 55, oil: null, gearbox: 27, batteryPct: null, powerHp: expectHp, torqueNm: 450 }, 'gearbox refreshed without blink; torque refreshed');
                // t = 301 s: 56F0 cooldown (5 min, separate from OBD PIDs) is over → asked once again; torque now older than 20 s → --
                advance(275000); lsC.calls.length = 0;
                await pollNow(bC);
                assert.strictEqual(didCalled(0x12, 0x56F0), 1, '56F0 asked once again after its own 5 min cooldown');
                assert.strictEqual(obdPid(0x5C), 0, 'PID 5C still not polled');
                await pic({ coolant: 55, oil: null, gearbox: 27, batteryPct: null, powerHp: null, torqueNm: null }, 'torque older than its 20 s hold expires honestly to --; coolant/gearbox refreshed');
                // CDS battery 78 appears: shown at once and kept 29 min, then honestly -- after 31 min without update
                push(lsC, OBD1, 'statusBattery2', { conditionBatteryChargingCondition: 78 });
                await pic({ coolant: 55, oil: null, gearbox: 27, batteryPct: 78, powerHp: null, torqueNm: null }, 'CDS battery 78 % appears on the widget');
                advance(29 * 60000);
                await pic({ coolant: null, oil: null, gearbox: null, batteryPct: 78, powerHp: null, torqueNm: null }, 'CDS battery 78 % is still kept after 29 min (30 min hold); OBD temps/gearbox (3 min / 2 min) expired meanwhile');
                advance(2 * 60000);
                await pic({ coolant: null, oil: null, gearbox: null, batteryPct: null, powerHp: null, torqueNm: null }, '31 min without refresh: battery honestly expires to -- too');
                // systems page: ambient −10 °C; OBD coolant fallback works; oil is -- (no supported source)
                push(lsC, ENV1, 'ExteriorTemperature', { temperatureExterior: 60 });
                await pollNow(bC);
                await bC.go(3);
                const t3 = await bC.draw(); clean(t3);
                const after = (label) => { const i = t3.indexOf(label); assert(i >= 0 && i + 1 < t3.length, 'systems row ' + label); return t3[i + 1]; };
                assert.strictEqual(after('За бортом'), '-10 °C', 'ambient −10 °C on the systems page');
                assert.strictEqual(after('ОЖ'), '55 °C', 'coolant from OBD 05 fallback on the systems page');
                assert.strictEqual(after('Масло ДВС'), '-- °C', 'engine oil honestly -- (CDS silent, OBD 5C unsupported)');
                assert.strictEqual(after('Масло АКПП'), '27 °C', 'gearbox oil from EGS 6000');
                await wait(350);
            } finally { try { rmdir(dirC); } catch (e) { /* ignore */ } }
        });

        /* ---------- 4g. engine temps: CDS values held 3 min, then OBD 05 fallback; oil CDS held and honestly -- without a source ---------- */
        await withClock(1792000000000, async (advance) => {
            const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'diaghub-'));
            const lsC = liveSignals({
                absent: ['de.bmw.infrastructure.analytics.BasicDataSet'],
                answer: (target, sid, data) => {
                    if (sid === 0x01) {
                        if (target === 0x12 && data[0] === 0x0C) return [0x41, 0x0C, 0x2E, 0xE0];
                        if (target === 0x12 && data[0] === 0x05) return [0x41, 0x05, 0x5F];         // 55 °C
                        if (target === 0x12 && data[0] === 0x5C) return [0x7F, 0x01, 0x12];
                        return [0x7F, 0x01, 0x11];
                    }
                    if (sid === 0x22) {
                        const did = (data[0] << 8) | data[1];
                        if (target === 0x18 && did === 0x6000) return [0x62, 0x60, 0x00, 0x43];
                        return [0x7F, 0x22, 0x31];
                    }
                    return [0x7F, sid, 0x11];
                },
            });
            try {
                const bC = await boot(dirC, { demo: 'off', autoScan: false }, { live: lsC });
                await wait(10);
                const obdPid = (pid) => lsC.calls.filter((c) => c.sid === 0x01 && c.target === 0x12 && c.data.length === 1 && c.data[0] === pid).length;
                const pic = async (exp, msg) => { const w = await bC.widget.draw({ spawnId: 1, big: false, visible: true }); samePic(w, Object.assign({ temp: (v) => v, tempU: '°C', demo: false }, exp), msg); };
                push(lsC, OBD1, 'statusBattery2', { conditionBatteryChargingCondition: 78 });
                push(lsC, OBD1, 'statusEngineTemperature', { temperatureEngineDrive: 138, temperatureEngineOilDrive: 148 });   // 90 °C / 100 °C
                bC.setVisible(false); bC.widget.setActive(true); bC.widget.resetCells();
                await pic({ coolant: 90, oil: 100, gearbox: null, batteryPct: 78, powerHp: null, torqueNm: null }, 'CDS ОЖ 90 °C и масло 100 °C (raw − 48)');
                advance(120000);
                await pic({ coolant: 90, oil: 100, gearbox: null, batteryPct: 78, powerHp: null, torqueNm: null }, '2 min later CDS temperatures are still held (no blink to --)');
                advance(61000);                             // 181 s > 3 min hold
                await pic({ coolant: null, oil: null, gearbox: null, batteryPct: 78, powerHp: null, torqueNm: null }, 'after 3 min without refresh ОЖ and oil honestly expire to --');
                await pollNow(bC);
                await pic({ coolant: 55, oil: null, gearbox: 27, batteryPct: 78, powerHp: null, torqueNm: null }, 'OBD 05 fallback brings ОЖ 55 °C; oil honestly -- (5C unsupported, CDS silent); CDS battery still kept');
                push(lsC, OBD1, 'statusEngineTemperature', { temperatureEngineDrive: 148, temperatureEngineOilDrive: 155 });   // 100 / 107 °C
                await pic({ coolant: 100, oil: 107, gearbox: 27, batteryPct: 78, powerHp: null, torqueNm: null }, 'fresh CDS temperatures win over OBD fallback (100 / 107 °C)');
                advance(5000); lsC.calls.length = 0;
                await pollNow(bC);
                assert.strictEqual(obdPid(0x05), 0, 'OBD 05 not polled while SOME/IP temperatures are fresh (5 s < 10 s)');
                advance(6000); lsC.calls.length = 0;        // 11 s since the CDS temperature
                await pollNow(bC);
                assert.strictEqual(obdPid(0x05), 1, 'OBD 05 polled once SOME/IP temperature is older than 10 s');
                assert.strictEqual(obdPid(0x5C), 0, 'PID 5C not polled (unsupported)');
                await pic({ coolant: 55, oil: 107, gearbox: 27, batteryPct: 78, powerHp: null, torqueNm: null }, 'newer OBD 05 ОЖ (55 °C) shown; oil 107 °C from CDS still held (3 min)');
            } finally { try { rmdir(dirC); } catch (e) { /* ignore */ } }
        });

        /* ---------- 4h. torque/rpm: 20 s hold (no blink after 1–2 missed cycles), then honest --; hp = 0 at valid rpm 0;
         * torque median filter suppresses a single-sample spike, a repeated new value passes; invalid 4095 is ignored ---------- */
        await withClock(1793000000000, async (advance) => {
            const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'diaghub-'));
            const lsC = liveSignals({ answer: (target, sid) => (sid === 0x01 ? [0x7F, 0x01, 0x11] : [0x7F, sid, 0x31]) });
            try {
                const bC = await boot(dirC, { demo: 'off', autoScan: false }, { live: lsC });
                await wait(10);
                const expectHp = (450 * 3000 / 9549) * 1.35962;
                const pic = async (exp, msg) => { const w = await bC.widget.draw({ spawnId: 1, big: false, visible: true }); samePic(w, Object.assign({ coolant: null, oil: null, gearbox: null, batteryPct: 78, temp: (v) => v, tempU: '°C', demo: false }, exp), msg); };
                const torque = (raw) => push(lsC, FES1, 'statusActualValueTorque2', { actualValueTorqueCrankshaft: raw });
                const rpm = (raw) => push(lsC, OBD1, 'statusEngineSpeed2', { actualValueRPMEngineCrankshaft: raw });
                push(lsC, OBD1, 'statusBattery2', { conditionBatteryChargingCondition: 78 });
                torque(2947); rpm(12000);                   // 450 Н·м, 3000 об/мин
                bC.setVisible(false); bC.widget.setActive(true); bC.widget.resetCells();
                await pic({ powerHp: expectHp, torqueNm: 450 }, 'hp = 450 × 3000 / 9549 × 1.35962 (~192), torque 450');
                advance(6000);                              // старый буфер 5 с истёк бы, новый hold 20 с — не мигаем
                await pic({ powerHp: expectHp, torqueNm: 450 }, '6 s without new samples: hp and torque stay (20 s hold, no blink)');
                advance(15000);                             // 21 s > 20 s
                await pic({ powerHp: null, torqueNm: null }, 'after 21 s without samples hp and torque honestly expire to --');
                torque(2947); rpm(0);
                await pic({ powerHp: 0, torqueNm: 450 }, 'rpm 0 is valid: hp = 0 (shown as 0, not --), torque 450');
                rpm(12000);
                await pic({ powerHp: expectHp, torqueNm: 450 }, 'rpm 3000 again → hp back');
                torque(4095);
                await pic({ powerHp: expectHp, torqueNm: 450 }, 'FES 4095 (invalid) does not erase torque 450');
                torque(4047);                               // 4047 × 0.5 − 1023.5 = 1000 Н·м
                await pic({ powerHp: expectHp, torqueNm: 450 }, 'single-sample torque spike to 1000 Nm is suppressed (still 450)');
                torque(2947);
                await pic({ powerHp: expectHp, torqueNm: 450 }, 'and stays 450 when the next sample is 450 again');
                torque(4047);                               // history [1000, 450, 1000]: median 3 → 1000, EMA 0.5 → 725
                await pic({ powerHp: (725 * 3000 / 9549) * 1.35962, torqueNm: 725 }, 'a real step 450 → 1000 Nm (next samples stay at 1000) passes the filter: 725 Nm (EMA) and matching hp');
            } finally { try { rmdir(dirC); } catch (e) { /* ignore */ } }
        });

        /* ---------- 4i. gearbox oil: EGS 6000 updates ~20 s, invalid/timeout never overwrites the last value, 2 min hold ---------- */
        await withClock(1794000000000, async (advance) => {
            const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'diaghub-'));
            let egs6000 = [0x62, 0x60, 0x00, 0x43];         // 27 °C
            const lsC = liveSignals({
                absent: ['de.bmw.infrastructure.analytics.BasicDataSet'],
                answer: (target, sid, data) => {
                    if (sid === 0x22) {
                        const did = (data[0] << 8) | data[1];
                        if (target === 0x18 && did === 0x6000) return egs6000;
                        return [0x7F, 0x22, 0x31];
                    }
                    if (sid === 0x01) return [0x7F, 0x01, 0x11];
                    return [0x7F, sid, 0x11];
                },
            });
            try {
                const bC = await boot(dirC, { demo: 'off', autoScan: false }, { live: lsC });
                await wait(10);
                const did6000 = () => lsC.calls.filter((c) => c.sid === 0x22 && c.target === 0x18 && ((c.data[0] << 8) | c.data[1]) === 0x6000).length;
                const pic = async (g, msg) => { const w = await bC.widget.draw({ spawnId: 1, big: false, visible: true }); samePic(w, { coolant: null, oil: null, gearbox: g, batteryPct: 78, powerHp: null, torqueNm: null, temp: (v) => v, tempU: '°C', demo: false }, msg); };
                push(lsC, OBD1, 'statusBattery2', { conditionBatteryChargingCondition: 78 });
                bC.setVisible(false); bC.widget.setActive(true); bC.widget.resetCells();
                await pollNow(bC);
                assert.strictEqual(did6000(), 1, 'EGS 6000 read on the first poll');
                await pic(27, 'gearbox oil 27 °C from EGS 6000');
                advance(25000); lsC.calls.length = 0;
                egs6000 = [0x62, 0x60, 0x00, 0xFF];         // 255 = invalid
                await pollNow(bC);
                assert.strictEqual(did6000(), 1, 'EGS 6000 re-read after 25 s');
                await pic(27, 'invalid 255 from EGS 6000 does not overwrite 27 °C (no blink to --)');
                advance(25000); lsC.calls.length = 0;       // t = 50 s
                egs6000 = null;                             // timeout
                await pollNow(bC);
                await wait(700);                            // let the 1 s DID timeout finish
                assert.strictEqual(did6000(), 1, 'EGS 6000 retried after timeout');
                await pic(27, 'EGS timeout at 50 s: last valid 27 °C still held (120 s window)');
                advance(75000);                             // t = 125 s > 120 s since the last valid read at t = 0
                lsC.calls.length = 0;
                await pic(null, 'at 125 s without a valid EGS reply the gearbox value honestly expires to --');
                assert.strictEqual(did6000(), 0, 'drawing the widget does not trigger polls by itself');
                egs6000 = [0x62, 0x60, 0x00, 0x43];
                await pollNow(bC);
                await pic(27, 'EGS 6000 answers again: 27 °C is back');
            } finally { try { rmdir(dirC); } catch (e) { /* ignore */ } }
        });

        /* ---------- 4j. garbage OBD replies (215 °C, 0xFFFF rpm) are rejected, valid −40 °C oil passes; garbage neither
         * poisons the display nor blocks the PID for good (unlike NRC 11/12/31) ---------- */
        await withClock(1795000000000, async (advance) => {
            const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'diaghub-'));
            const lsC = liveSignals({
                absent: ['de.bmw.infrastructure.analytics.BasicDataSet'],
                answer: (target, sid, data) => {
                    if (sid === 0x01) {
                        if (target === 0x12 && data[0] === 0x05) return [0x41, 0x05, 0xFF];         // 215 °C — мусор
                        if (target === 0x12 && data[0] === 0x0C) return [0x41, 0x0C, 0xFF, 0xFF];   // 16383.75 rpm — мусор
                        if (target === 0x12 && data[0] === 0x5C) return [0x41, 0x5C, 0x00];         // 0 − 40 = −40 °C — валидно
                        return [0x7F, 0x01, 0x11];
                    }
                    return [0x7F, sid, 0x31];
                },
            });
            try {
                const bC = await boot(dirC, { demo: 'off', autoScan: false }, { live: lsC });
                await wait(10);
                const obdPid = (pid) => lsC.calls.filter((c) => c.sid === 0x01 && c.target === 0x12 && c.data.length === 1 && c.data[0] === pid).length;
                const pic = async (exp, msg) => { const w = await bC.widget.draw({ spawnId: 1, big: false, visible: true }); samePic(w, Object.assign({ gearbox: null, batteryPct: null, temp: (v) => v, tempU: '°C', demo: false }, exp), msg); };
                push(lsC, FES1, 'statusActualValueTorque2', { actualValueTorqueCrankshaft: 2947 });   // 450 Н·м
                bC.setVisible(false); bC.widget.setActive(true); bC.widget.resetCells();
                await pollNow(bC);
                await pic({ coolant: null, oil: -40, powerHp: null, torqueNm: 450 }, 'OBD 05 = 215 °C and OBD 0C = 0xFFFF are rejected; valid 5C = −40 °C passes; hp stays --');
                advance(3000); lsC.calls.length = 0;
                await pollNow(bC);
                assert.strictEqual(obdPid(0x0C), 1, 'rpm PID 0C is retried after 2 s (garbage value does not block the PID)');
                assert.strictEqual(obdPid(0x05), 0, 'coolant PID 05 waits its 8 s retry pause after a bad value');
                assert.strictEqual(obdPid(0x5C), 0, 'oil value is fresh (10 s refresh)');
                await pic({ coolant: null, oil: -40, powerHp: null, torqueNm: 450 }, 'still no invented values after 3 s');
            } finally { try { rmdir(dirC); } catch (e) { /* ignore */ } }
        });

        console.log('diag_hub: ' + allow.length + ' allowed requests, ' + deny.length + ' blocked, model checks, ' + 5 + ' pages rendered, widget big+small (black M, six tiles, smooth temperature colours, hp/torque), battery/gearbox data-layer regressions, cold-start reliability (OBD PID isolation, holds, fallbacks, torque filter, getter polling).');
        console.log('M Vitals / Pulse Diagnostics read-only checks passed.');
    } finally {
        Module._load = load; global.setInterval = realSetInterval;
        try { rmdir(dir); } catch (e) { /* ignore */ }
    }
    process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
