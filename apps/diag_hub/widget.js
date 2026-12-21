'use strict';
/**
 * widget.js - home-screen widget for Pulse Diagnostics.
 *
 * Big widget (384x256 logical, drawn at twice the pixels): a dark M-style panel with
 *   - engine coolant temperature
 *   - engine oil temperature
 *   - gearbox oil temperature
 *   - fault count (from the last read-only scan)
 *   - 12 V battery charge
 * Small widget: the same five values in the HMI layout's text lines (ASCII only, as the
 * HMI strips non-ASCII from those cells).
 *
 * Pure drawing: no vehicle access, no network; the caller supplies the numbers.
 */
const U = require('./ui');
const { withAlpha } = require('./kit/canvas');

const T = U.T, IVORY = '#FFFFFF', AMBER = '#FFC12E', CORAL = '#FF3D4A', BLUE = '#7ABBFF', MBLUE = '#8AC6FF', MINT = '#8AC6FF';
// Brighter than the app's large-screen palette: the home-screen HMI composites the picture
// over its own glass card, fades the edges and dims an unfocused tile, so dark/low-contrast
// pixels turn muddy. Keep this palette deliberately light and high-contrast.
const CARD_STOPS = [[0, '#2C3F58'], [0.52, '#203048'], [1, '#172435']];
const CARD_EDGE = withAlpha('#A9C6EE', 0.72);
const CARD_TOP_LINE = withAlpha('#FFFFFF', 0.16);
const LABEL = '#DDE9F9';
const MUTED = '#BDD0E8';
const TRACK = '#3D5068';
const RED_ZONE = withAlpha('#FF4252', 0.62);

const isNum = (x) => typeof x === 'number' && isFinite(x);

function tempColor(v, kind) {
    if (!isNum(v)) return MUTED;
    if (kind === 'coolant') return v > 115 ? CORAL : v > 105 ? AMBER : v < 55 ? BLUE : MINT;
    if (kind === 'oil') return v > 135 ? CORAL : v > 120 ? AMBER : v < 60 ? BLUE : AMBER;
    if (kind === 'gearbox') return v > 120 ? CORAL : v > 105 ? AMBER : v < 40 ? BLUE : MINT;
    return MUTED;
}
function tempValueColor(v, kind) {
    if (!isNum(v)) return MUTED;
    if (kind === 'coolant') return v > 115 ? CORAL : v > 105 ? AMBER : v < 55 ? BLUE : IVORY;
    if (kind === 'oil') return v > 135 ? CORAL : v > 120 ? AMBER : v < 60 ? BLUE : AMBER;
    if (kind === 'gearbox') return v > 120 ? CORAL : v > 105 ? AMBER : v < 40 ? BLUE : IVORY;
    return MUTED;
}
function batteryColor(v) { return !isNum(v) ? MUTED : v < 35 ? CORAL : v < 50 ? AMBER : MINT; }
function batteryValueColor(v) { return !isNum(v) ? MUTED : v < 35 ? CORAL : v < 50 ? AMBER : IVORY; }

function fitSize(cv, s, size, width, font, spacing) {
    let z = size;
    const opt = { font: font || 'bold', spacing: spacing == null ? 0.4 : spacing };
    while (z > 6 && cv.textWidth(String(s), z, opt) > width) z -= 0.5;
    return z;
}

function safeBox(w, h, safe) {
    const s = Array.isArray(safe) && safe.length === 4 ? safe
        : Array.isArray(safe) && safe.length === 2 ? [safe[0], safe[1], safe[0], safe[1]]
            : [0.09, 0.10, 0.09, 0.10];
    // Keep further from the edges than the old 10%/16% box: the HMI fades the top most and can
    // reach deeper on some cars (eDrive uses 15% sides, 21% top, 19% bottom for Medium).
    const x0 = Math.round(w * (s[0] + 0.045));
    const x1 = w - Math.round(w * (s[2] + 0.045));
    const y0 = Math.round(h * (s[1] + 0.095));
    const y1 = h - Math.round(h * (s[3] + 0.055));
    return { x0, x1, y0, y1, w: x1 - x0, h: y1 - y0 };
}

function card(cv, x, y, w, h, color) {
    cv.card(x, y, w, h, 7, CARD_STOPS);
    // top glass highlight + crisp edge
    cv.fillRect(x + 8, y + 1.2, w - 16, 1, CARD_TOP_LINE);
    cv.strokeRoundRect(x, y, w, h, 7, 1.2, CARD_EDGE);
    if (color) cv.roundRect(x + 11, y + 8, 22, 3, 1.5, color);
}

// bright custom bar (the app's U.hbar uses the darker large-screen track)
function bar(cv, x, y, w, h, value, min, max, color, redFrom) {
    const r = h / 2;
    cv.roundRect(x, y, w, h, r, TRACK);
    if (redFrom != null) {
        const r0 = Math.max(0, Math.min(1, (redFrom - min) / (max - min)));
        cv.roundRect(x + w * r0, y, Math.max(h, w * (1 - r0)), h, r, RED_ZONE);
    }
    if (isNum(value)) {
        const f = Math.max(0, Math.min(1, (value - min) / (max - min)));
        if (f > 0.004) cv.roundRect(x, y, Math.max(h, w * f), h, r, color);
    }
}

function faultSub(f) {
    if (!f || !f.hasScan) return 'нет скана';
    if (!f.total) return 'ошибок нет';
    if (f.active) return f.active + ' ' + (f.active === 1 ? 'активная' : 'активных');
    if (f.pending) return f.pending + ' ' + (f.pending === 1 ? 'ожидает' : 'ожидают');
    if (f.stored) return f.stored + ' в памяти';
    if (f.history) return f.history + ' в истории';
    return '';
}

function faultColor(f) {
    if (!f || !f.hasScan) return MUTED;
    if (f.active) return CORAL;
    if (f.pending || f.stored) return AMBER;
    return MBLUE;
}

/**
 * Big widget picture. cv is a Canvas or ScaledCanvas; w/h are the logical size from app.json
 * (384x256). data = { coolant, oil, gearbox, batteryPct (raw units), faults, temp(v), tempU,
 * tempLetter, demo }. Values may be null when the car has not sent them.
 */
function drawBig(cv, w, h, data, opts) {
    const d = data || {};
    const box = safeBox(w, h, (opts && opts.safe) || [0.09, 0.10]);
    const { x0, x1, y0, y1, w: iw, h: ih } = box;

    // Full-bleed, opaque and deliberately brighter than near-black. The HMI's Drive Recorder
    // template otherwise draws its own native widget background / edge mask over our picture;
    // app.json sets the layout's "background" cell to false (as GIF Home does for its
    // "Original colours, native background off" mode), and our own opaque panel replaces it.
    // The HMI still applies its shadow_content edge mask, which the safe margins keep clear of.
    cv.gradientRect(0, 0, w, h, [[0, '#0C192C'], [0.52, '#0A1526'], [1, '#050A14']]);
    for (let yy = 0; yy < h; yy += 16) cv.fillRect(0, yy, w, 1, withAlpha('#7FB8FF', 0.025));

    // header: M stripes, PULSE, subtitle, demo badge
    U.mStripes(cv, x0 + 1, y0 + 2, 0.68);
    const pw = cv.text('PULSE', x0 + 31, y0 + 15, 17, IVORY, { font: 'bold', spacing: 1.2 });
    const subX = x0 + 31 + pw + 10;
    cv.text('ДИАГНОСТИКА', subX, y0 + 15, 8.8, MUTED, { font: 'bold', spacing: 0.9 });
    if (d.demo) cv.text('ДЕМО', x1, y0 + 15, 8.8, AMBER, { font: 'bold', spacing: 0.9, align: 'right' });

    // rows
    const gap = 8, topY = y0 + 30;
    const avail = y1 - topY;
    const topH = Math.round(avail * 0.49);
    const botY = topY + topH + gap;
    const botH = y1 - botY;
    const topW = Math.floor((iw - gap) / 2);
    const botW = Math.floor((iw - 2 * gap) / 3);
    const bx2 = x0 + topW + gap;
    const tx = [x0, x0 + botW + gap, x0 + 2 * (botW + gap)];

    /* ---- faults card ---- */
    const f = d.faults || { hasScan: false };
    const fc = faultColor(f);
    card(cv, x0, topY, topW, topH, fc);
    cv.text('ОШИБКИ', x0 + 11, topY + 24, 9.5, LABEL, { font: 'bold', spacing: 0.8 });
    const fTxt = f.hasScan ? String(f.total) : '--';
    const fBase = topY + topH - 17;
    const fw = cv.text(fTxt, x0 + 11, fBase, 32, f.hasScan ? (f.active ? CORAL : f.total ? IVORY : MBLUE) : MUTED, { font: 'num' });
    cv.text('шт', x0 + 11 + fw + 4, fBase - 1, 10, MUTED, { font: 'bold' });
    const sub = faultSub(f);
    if (sub) {
        const room = topW - 22 - fw - 18;
        const sz = fitSize(cv, sub, 9.5, Math.max(28, room), 'bold', 0.2);
        cv.text(sub, x0 + topW - 11, fBase - 2, sz, !f.hasScan ? MUTED : f.active ? CORAL : (f.pending || f.stored) ? AMBER : LABEL, { font: 'bold', spacing: 0.2, align: 'right' });
    }

    /* ---- battery card ---- */
    const batt = isNum(d.batteryPct) ? d.batteryPct : null;
    const bc = batteryColor(batt);
    card(cv, bx2, topY, topW, topH, bc);
    cv.text('ЗАРЯД АКБ', bx2 + 11, topY + 24, 9.5, LABEL, { font: 'bold', spacing: 0.8 });
    cv.text('12 В', bx2 + topW - 11, topY + 24, 8.8, MUTED, { font: 'bold', spacing: 0.5, align: 'right' });
    const bTxt = batt == null ? '--' : String(Math.round(batt));
    const bBase = topY + topH - 17;
    const bw = cv.text(bTxt, bx2 + 11, bBase, 32, batteryValueColor(batt), { font: 'num' });
    cv.text('%', bx2 + 11 + bw + 4, bBase - 1, 13, batt == null ? MUTED : IVORY, { font: 'bold' });
    bar(cv, bx2 + 11, topY + topH - 11, topW - 22, 5, batt, 0, 100, bc, null);

    /* ---- temperature cards ---- */
    const temps = [
        { label: 'ОЖ', v: d.coolant, kind: 'coolant', min: 40, max: 130, red: 115 },
        { label: 'МАСЛО ДВС', v: d.oil, kind: 'oil', min: 50, max: 150, red: 135 },
        { label: 'МАСЛО АКПП', v: d.gearbox, kind: 'gearbox', min: 30, max: 140, red: 120 },
    ];
    temps.forEach((r, i) => {
        const x = tx[i], y = botY, cw = botW;
        const tc = tempColor(r.v, r.kind), vc = tempValueColor(r.v, r.kind);
        card(cv, x, y, cw, botH, tc);
        const ls = fitSize(cv, r.label, 9.5, cw - 20, 'bold', 0.45);
        cv.text(r.label, x + 10, y + 23, ls, LABEL, { font: 'bold', spacing: 0.45 });
        const num = isNum(r.v) ? U.formatNumber(d.temp(r.v), 0) : '--';
        const vBase = y + botH - 17;
        const vw = cv.text(num, x + 10, vBase, 24, vc, { font: 'num' });
        cv.text(d.tempU || '°C', x + 10 + vw + 4, vBase - 1, 10.5, MUTED, { font: 'bold' });
        bar(cv, x + 10, y + botH - 11, cw - 20, 5, r.v, r.min, r.max, tc, r.red);
    });
}

/**
 * Text cells for the HMI's small widget layout (ASCII only: the HMI strips non-ASCII from
 * these strings). The picture (BackgroundImage1) is used by the big widget.
 */
function smallCells(d) {
    const x = d || {};
    const t = (v) => (isNum(v) ? String(Math.round(x.temp(v))) + (x.tempLetter || 'C') : '--');
    const b = isNum(x.batteryPct) ? Math.round(x.batteryPct) + '%' : '--%';
    const f = x.faults && x.faults.hasScan ? String(x.faults.total) : '--';
    return {
        Title: ['Pulse', 'Text'],
        TextRecordings: ['Coolant ' + t(x.coolant), 'Text'],
        TextCam: ['Oil ' + t(x.oil), 'Text'],
        TimeElapsed: ['Gearbox ' + t(x.gearbox), 'Text'],
        TimeRemaining: ['Faults ' + f + ' | 12V ' + b, 'Text'],
        ProgressbarVisible: [isNum(x.batteryPct), 'Bool'],
        Progress: [isNum(x.batteryPct) ? Math.round(Math.max(0, Math.min(1, x.batteryPct / 100)) * 100) / 100 : 0, 'Float'],
    };
}

module.exports = { drawBig, smallCells, tempColor, tempValueColor, batteryColor, batteryValueColor, safeBox, faultSub, fitSize };
