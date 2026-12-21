'use strict';
/**
 * widget.js - home-screen widget for Pulse Diagnostics.
 *
 * Big widget (384x256 logical, drawn at twice the pixels): a full-bleed opaque panel with
 *   - engine coolant temperature
 *   - engine oil temperature
 *   - gearbox oil temperature
 *   - fault count (from the last read-only scan)
 *   - 12 V battery charge
 * Two palettes: "light" (default; light silver panel, dark text, M accents) and "dark"
 * (graphite Pulse M panel). The light one is the default because the HMI's Drive Recorder
 * template draws the picture through a dark edge/vignette mask that turns dark panels muddy.
 * Small widget: the same five values in the HMI layout's text lines (ASCII only, as the
 * HMI strips non-ASCII from those cells).
 *
 * Pure drawing: no vehicle access, no network; the caller supplies the numbers.
 */
const { withAlpha } = require('./kit/canvas');

const isNum = (x) => typeof x === 'number' && isFinite(x);

const PALETTES = {
    light: {
        bg: [[0, '#F2F6FC'], [0.52, '#E2EBF6'], [1, '#D0DDEE']],
        scan: withAlpha('#4F79B0', 0.045),
        card: [[0, '#FFFFFF'], [0.55, '#F8FBFF'], [1, '#E7F0FA']],
        edge: withAlpha('#6B84A6', 0.62),
        topLine: withAlpha('#FFFFFF', 0.95),
        text: '#0B1626',
        label: '#3B4D64',
        muted: '#566A84',
        track: '#C3D1E1',
        redZone: withAlpha('#E7222E', 0.38),
        blue: '#1E6BE0',
        amber: '#B96B00',
        coral: '#D51E2B',
        stripes: ['#2F8CFF', '#1F5FE0', '#E7222E'],
    },
    dark: {
        bg: [[0, '#0C192C'], [0.52, '#0A1526'], [1, '#050A14']],
        scan: withAlpha('#7FB8FF', 0.025),
        card: [[0, '#2C3F58'], [0.52, '#203048'], [1, '#172435']],
        edge: withAlpha('#A9C6EE', 0.72),
        topLine: withAlpha('#FFFFFF', 0.16),
        text: '#FFFFFF',
        label: '#DDE9F9',
        muted: '#BDD0E8',
        track: '#3D5068',
        redZone: withAlpha('#FF4252', 0.62),
        blue: '#7ABBFF',
        amber: '#FFC12E',
        coral: '#FF3D4A',
        stripes: ['#7FB8FF', '#2E6DE0', '#E7222E'],
    },
};
let P = PALETTES.light;

function tempColor(v, kind) {
    if (!isNum(v)) return P.muted;
    if (kind === 'coolant') return v > 115 ? P.coral : v > 105 ? P.amber : P.blue;
    if (kind === 'oil') return v > 135 ? P.coral : v > 120 ? P.amber : v < 60 ? P.blue : P.amber;
    if (kind === 'gearbox') return v > 120 ? P.coral : v > 105 ? P.amber : P.blue;
    return P.muted;
}
function tempValueColor(v, kind) {
    if (!isNum(v)) return P.muted;
    if (kind === 'coolant') return v > 115 ? P.coral : v > 105 ? P.amber : v < 55 ? P.blue : P.text;
    if (kind === 'oil') return v > 135 ? P.coral : v > 120 ? P.amber : v < 60 ? P.blue : P.amber;
    if (kind === 'gearbox') return v > 120 ? P.coral : v > 105 ? P.amber : v < 40 ? P.blue : P.text;
    return P.muted;
}
function batteryColor(v) { return !isNum(v) ? P.muted : v < 35 ? P.coral : v < 50 ? P.amber : P.blue; }
function batteryValueColor(v) { return !isNum(v) ? P.muted : v < 35 ? P.coral : v < 50 ? P.amber : P.text; }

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

function stripes(cv, x, y, scale) {
    const k = scale || 1;
    [[P.stripes[0], 0], [P.stripes[1], 7], [P.stripes[2], 14]].forEach(([c, dx]) => {
        cv.fill([[x + (dx + 4) * k, y], [x + (dx + 8.5) * k, y], [x + (dx + 2.5) * k, y + 12 * k], [x + (dx - 2) * k, y + 12 * k]], c);
    });
}

function card(cv, x, y, w, h, color) {
    cv.card(x, y, w, h, 7, P.card);
    // top glass highlight + crisp edge
    cv.fillRect(x + 8, y + 1.2, w - 16, 1, P.topLine);
    cv.strokeRoundRect(x, y, w, h, 7, 1.2, P.edge);
    if (color) cv.roundRect(x + 11, y + 8, 22, 3, 1.5, color);
}

// custom bar (the app's U.hbar uses the darker large-screen track)
function bar(cv, x, y, w, h, value, min, max, color, redFrom) {
    const r = h / 2;
    cv.roundRect(x, y, w, h, r, P.track);
    if (redFrom != null) {
        const r0 = Math.max(0, Math.min(1, (redFrom - min) / (max - min)));
        cv.roundRect(x + w * r0, y, Math.max(h, w * (1 - r0)), h, r, P.redZone);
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
    if (!f || !f.hasScan) return P.muted;
    if (f.active) return P.coral;
    if (f.pending || f.stored) return P.amber;
    return P.blue;
}

/**
 * Big widget picture. cv is a Canvas or ScaledCanvas; w/h are the logical size from app.json
 * (384x256). data = { coolant, oil, gearbox, batteryPct (raw units), faults, temp(v), tempU,
 * tempLetter, demo }. opts = { safe, theme: 'light' | 'dark' }. Values may be null when the car
 * has not sent them.
 */
function drawBig(cv, w, h, data, opts) {
    const o = opts || {};
    const d = data || {};
    P = PALETTES[o.theme === 'dark' ? 'dark' : 'light'];
    const box = safeBox(w, h, o.safe || [0.09, 0.10]);
    const { x0, x1, y0, y1, w: iw, h: ih } = box;

    // Full-bleed, opaque panel. The HMI's Drive Recorder template normally draws its picture
    // through LT_Label_WidgetBackgroundMask / shadow_content (dark edge, strongest at the top);
    // the layout's native background cell is off (app.json "background": false), and our own
    // bright opaque panel replaces the dark HMI surface. The light palette leaves the brightest
    // possible pixels under the skin mask.
    cv.gradientRect(0, 0, w, h, P.bg);
    for (let yy = 0; yy < h; yy += 16) cv.fillRect(0, yy, w, 1, P.scan);

    // header: M stripes, PULSE, subtitle, demo badge
    stripes(cv, x0 + 1, y0 + 2, 0.68);
    const pw = cv.text('PULSE', x0 + 31, y0 + 15, 17, P.text, { font: 'bold', spacing: 1.2 });
    const subX = x0 + 31 + pw + 10;
    cv.text('ДИАГНОСТИКА', subX, y0 + 15, 8.8, P.muted, { font: 'bold', spacing: 0.9 });
    if (d.demo) cv.text('ДЕМО', x1, y0 + 15, 8.8, P.amber, { font: 'bold', spacing: 0.9, align: 'right' });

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
    cv.text('ОШИБКИ', x0 + 11, topY + 24, 9.5, P.label, { font: 'bold', spacing: 0.8 });
    const fTxt = f.hasScan ? String(f.total) : '--';
    const fBase = topY + topH - 17;
    const fw = cv.text(fTxt, x0 + 11, fBase, 32, f.hasScan ? (f.active ? P.coral : f.total ? P.text : P.blue) : P.muted, { font: 'num' });
    cv.text('шт', x0 + 11 + fw + 4, fBase - 1, 10, P.muted, { font: 'bold' });
    const sub = faultSub(f);
    if (sub) {
        const room = topW - 22 - fw - 18;
        const sz = fitSize(cv, sub, 9.5, Math.max(28, room), 'bold', 0.2);
        cv.text(sub, x0 + topW - 11, fBase - 2, sz, !f.hasScan ? P.muted : f.active ? P.coral : (f.pending || f.stored) ? P.amber : P.label, { font: 'bold', spacing: 0.2, align: 'right' });
    }

    /* ---- battery card ---- */
    const batt = isNum(d.batteryPct) ? d.batteryPct : null;
    const bc = batteryColor(batt);
    card(cv, bx2, topY, topW, topH, bc);
    cv.text('ЗАРЯД АКБ', bx2 + 11, topY + 24, 9.5, P.label, { font: 'bold', spacing: 0.8 });
    cv.text('12 В', bx2 + topW - 11, topY + 24, 8.8, P.muted, { font: 'bold', spacing: 0.5, align: 'right' });
    const bTxt = batt == null ? '--' : String(Math.round(batt));
    const bBase = topY + topH - 17;
    const bw = cv.text(bTxt, bx2 + 11, bBase, 32, batteryValueColor(batt), { font: 'num' });
    cv.text('%', bx2 + 11 + bw + 4, bBase - 1, 13, batt == null ? P.muted : P.text, { font: 'bold' });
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
        cv.text(r.label, x + 10, y + 23, ls, P.label, { font: 'bold', spacing: 0.45 });
        const num = isNum(r.v) ? String(Math.round(d.temp(r.v))) : '--';
        const vBase = y + botH - 17;
        const vw = cv.text(num, x + 10, vBase, 24, vc, { font: 'num' });
        cv.text(d.tempU || '°C', x + 10 + vw + 4, vBase - 1, 10.5, P.muted, { font: 'bold' });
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

module.exports = { drawBig, smallCells, tempColor, tempValueColor, batteryColor, batteryValueColor, safeBox, faultSub, fitSize, PALETTES };
