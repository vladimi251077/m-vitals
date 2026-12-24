'use strict';
/**
 * widget.js - home-screen widget for Pulse Diagnostics.
 *
 * Big and small widget (384x256 logical, drawn at twice the pixels): a full-bleed opaque black
 * BMW M panel of six large tiles (3 x 2) that fill the picture, with just a slim M tri-colour
 * accent strip on top (and a small ДЕМО badge in demo mode; no brand heading):
 *   top row:    Л.С. (power, hp) | Н/М (torque, N·m) | ЗАРЯД АКБ 12 В
 *   bottom row: ОЖ               | МАСЛО ДВС          | МАСЛО АКПП
 * The picture goes into BMW BasicWidget's picture cells (BackgroundImage_Big / BackgroundImage_Small,
 * a plain LT_Label_WidgetBackground child with no shadow_content mask), so the HMI draws it without
 * the Drive Recorder vignette; both sizes get the same panel picture.
 * Theme "m" (the only one, and the default for empty/unknown values): pure black background, dark
 * graphite cards with hairline frames, M tri-colour stripes and bright white values. The temperature
 * digits, accent bars and gauges follow a continuous blue -> silver-white -> amber -> red ramp keyed
 * on the real coolant/oil temperature in °C (tempColor), so they stay correct in imperial units too.
 *
 * Pure drawing: no vehicle access, no network; the caller supplies the numbers.
 */
const { withAlpha } = require('./kit/canvas');

const isNum = (x) => typeof x === 'number' && isFinite(x);

const PALETTES = {
    m: {
        bg: '#050506',
        card: [[0, '#191D24'], [0.55, '#101319'], [1, '#0A0C10']],
        edge: withAlpha('#FFFFFF', 0.17),
        topLine: withAlpha('#FFFFFF', 0.09),
        text: '#FFFFFF',
        label: '#D2DAE5',
        muted: '#8E98A6',
        track: '#232830',
        redZone: withAlpha('#FF2D3A', 0.32),
        blue: '#3BA9FF',
        amber: '#FFB02E',
        coral: '#FF3B45',
        power: '#3BA9FF',
        torque: '#5B86FF',
        demo: '#FFB02E',
        demoBg: withAlpha('#FFB02E', 0.13),
        stripes: ['#3BA9FF', '#1D4ED8', '#FF2D3A'],
    },
};
let P = PALETTES.m;

/* ---------- smooth temperature colours ----------
 * Control points [°C, colour] per sensor, covering its realistic range: bright M blue cold,
 * cool silver -> neutral white in the normal band, amber past it and bright M red from the red
 * zone (coolant > 115 °C, engine oil > 135 °C, gearbox oil > 120 °C) to the top of the scale.
 * Colours between two control points are interpolated linearly in RGB; outside the range the end
 * colour is held. Nothing jumps: the ramp is continuous over the whole scale.
 */
const TEMP_STOPS = {
    coolant: [[40, '#38A6FF'], [54, '#7DC7FF'], [66, '#D9E7F8'], [74, '#F4F7FB'], [104, '#F4F7FB'],
        [109, '#FFB02E'], [115, '#FF2D3A'], [130, '#FF2D3A']],
    oil: [[50, '#38A6FF'], [60, '#7DC7FF'], [70, '#D9E7F8'], [78, '#F4F7FB'], [118, '#F4F7FB'],
        [126, '#FFB02E'], [135, '#FF2D3A'], [150, '#FF2D3A']],
    gearbox: [[30, '#38A6FF'], [40, '#7DC7FF'], [50, '#D9E7F8'], [58, '#F4F7FB'], [102, '#F4F7FB'],
        [110, '#FFB02E'], [120, '#FF2D3A'], [140, '#FF2D3A']],
};
function hexRgb(s) {
    const v = String(s).replace('#', '');
    return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}
function hex2(n) {
    const s = Math.max(0, Math.min(255, Math.round(n))).toString(16).toUpperCase();
    return s.length < 2 ? '0' + s : s;
}
const TEMP_RGB = {};
Object.keys(TEMP_STOPS).forEach((k) => { TEMP_RGB[k] = TEMP_STOPS[k].map((s) => [s[0], hexRgb(s[1])]); });

/**
 * Continuous colour for a temperature: v is the real value in °C, kind is 'coolant' | 'oil' |
 * 'gearbox'. Returns an opaque '#RRGGBB' string, or the muted grey for no data / unknown kind.
 */
function tempColor(v, kind) {
    const st = TEMP_RGB[kind];
    if (!isNum(v) || !st) return P.muted;
    let a, b;
    if (v <= st[0][0]) { a = st[0]; b = st[0]; }
    else if (v >= st[st.length - 1][0]) { a = st[st.length - 1]; b = a; }
    else {
        a = st[0]; b = st[st.length - 1];
        for (let i = 1; i < st.length; i++) {
            if (v <= st[i][0]) { a = st[i - 1]; b = st[i]; break; }
        }
    }
    const t = b[0] === a[0] ? 0 : (v - a[0]) / (b[0] - a[0]);
    const c0 = a[1], c1 = b[1];
    return '#' + hex2(c0[0] + (c1[0] - c0[0]) * t) + hex2(c0[1] + (c1[1] - c0[1]) * t) + hex2(c0[2] + (c1[2] - c0[2]) * t);
}
/** Digits use the same smooth ramp as the accent bar and gauge. */
function tempValueColor(v, kind) { return tempColor(v, kind); }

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
            : [0.025, 0.03, 0.025, 0.03];
    // The M layout fills the picture: only modest margins (2.5% sides, 3% top/bottom = 10 x 8 logical
    // px on 384x256) so the six tiles reach the edges without touching them. BasicWidget draws the
    // picture through LT_Label_WidgetBackground with no mask, so no extra inset is needed.
    const x0 = Math.round(w * s[0]);
    const x1 = w - Math.round(w * s[2]);
    const y0 = Math.round(h * s[1]);
    const y1 = h - Math.round(h * s[3]);
    return { x0, x1, y0, y1, w: x1 - x0, h: y1 - y0 };
}

function stripes(cv, x, y, scale) {
    const k = scale || 1;
    [[P.stripes[0], 0], [P.stripes[1], 7], [P.stripes[2], 14]].forEach(([c, dx]) => {
        cv.fill([[x + (dx + 4) * k, y], [x + (dx + 8.5) * k, y], [x + (dx + 2.5) * k, y + 12 * k], [x + (dx - 2) * k, y + 12 * k]], c);
    });
}

// custom bar (the app's U.hbar uses the darker large-screen track)
function bar(cv, x, y, w, h, value, min, max, color, redFrom) {
    const r = h / 2;
    cv.roundRect(x, y, w, h, r, P.track);
    if (redFrom != null) {
        const f0 = Math.max(0, Math.min(1, (redFrom - min) / (max - min)));
        cv.roundRect(x + w * f0, y, Math.max(h, w * (1 - f0)), h, r, P.redZone);
    }
    if (isNum(value)) {
        const f = Math.max(0, Math.min(1, (value - min) / (max - min)));
        if (f > 0.004) cv.roundRect(x, y, Math.max(h, w * f), h, r, color);
    }
}

/** One widget tile: graphite card, hairline frame, coloured accent, label, big value, unit and bar. */
function tile(cv, x, y, w, h, t) {
    cv.card(x, y, w, h, 9, P.card);
    cv.fillRect(x + 12, y + 1.2, w - 24, 1, P.topLine);
    cv.strokeRoundRect(x, y, w, h, 9, 1.2, P.edge);
    cv.roundRect(x + 12, y + 10, 28, 3.5, 1.75, t.accent);
    const ls = fitSize(cv, t.label, 11.5, w - 24 - (t.note ? 26 : 0), 'bold', 0.8);
    cv.text(t.label, x + 12, y + 28, ls, P.label, { font: 'bold', spacing: 0.8 });
    if (t.note) cv.text(t.note, x + w - 12, y + 28, 9.2, P.muted, { font: 'bold', spacing: 0.5, align: 'right' });
    const base = y + h - 27;
    const vw = cv.text(t.num, x + 12, base, 42, t.valueColor, { font: 'num' });
    cv.text(t.unit, x + 12 + vw + 5, base - 2, 14, P.muted, { font: 'bold' });
    bar(cv, x + 12, y + h - 16, w - 24, 7, t.v, t.min, t.max, t.fill, t.redFrom);
}

function numText(v, conv) {
    return isNum(v) ? String(Math.round(conv ? conv(v) : v)) : '--';
}

/**
 * Big widget picture. cv is a Canvas or ScaledCanvas; w/h are the logical size from app.json
 * (384x256). data = { coolant, oil, gearbox, batteryPct (raw units, temps in °C), powerHp, torqueNm,
 * temp(v), tempU, tempLetter, demo }. opts = { safe, theme: 'm' }. Values may be null when the car
 * has not sent them. Old saved theme names ('light' / 'dark') fall back to the black M theme.
 */
function drawBig(cv, w, h, data, opts) {
    const o = opts || {};
    const d = data || {};
    P = PALETTES[o.theme] || PALETTES.m;
    const box = safeBox(w, h, o.safe);
    const { x0, x1, y0, y1, w: iw, h: ih } = box;

    // Full-bleed, opaque black panel in BMW BasicWidget's picture cells (LT_Label_WidgetBackground,
    // no mask / shadow_content), so no HMI vignette is drawn over it.
    cv.fillRect(0, 0, w, h, P.bg);

    // slim top accent: M tri-colour stripes on the left, small ДЕМО badge on the right (demo mode only)
    stripes(cv, x0 + 2, y0 + 1.5, 0.82);
    if (d.demo) {
        const tw = cv.textWidth('ДЕМО', 8.2, { font: 'bold', spacing: 0.8 });
        const bw = tw + 14, bh = 13, bx = x1 - bw, by = y0;
        cv.roundRect(bx, by, bw, bh, 3.5, P.demoBg);
        cv.strokeRoundRect(bx, by, bw, bh, 3.5, 1, withAlpha(P.demo, 0.72));
        cv.text('ДЕМО', x1 - 7, y0 + 9.5, 8.2, P.demo, { font: 'bold', spacing: 0.8, align: 'right' });
    }

    // 3 x 2 grid of large tiles filling the rest of the picture
    const gap = 8, rowTop = y0 + 18;
    const tw = Math.floor((iw - 2 * gap) / 3);
    const th = Math.floor((y1 - rowTop - gap) / 2);
    const tx = [x0, x0 + tw + gap, x0 + 2 * (tw + gap)];
    const ty = [rowTop, rowTop + th + gap];

    const hp = isNum(d.powerHp) ? d.powerHp : null;
    const nm = isNum(d.torqueNm) ? d.torqueNm : null;
    const batt = isNum(d.batteryPct) ? d.batteryPct : null;
    const bc = batteryColor(batt);
    // colour comes from the real value in °C (r.v); the digits use d.temp(r.v) for display
    const temps = [
        { label: 'ОЖ', v: d.coolant, kind: 'coolant', min: 40, max: 130, red: 115 },
        { label: 'МАСЛО ДВС', v: d.oil, kind: 'oil', min: 50, max: 150, red: 135 },
        { label: 'МАСЛО АКПП', v: d.gearbox, kind: 'gearbox', min: 30, max: 140, red: 120 },
    ];
    const tiles = [
        { label: 'Л.С.', v: hp, min: 0, max: 500, num: numText(hp), unit: 'л.с.', accent: hp == null ? P.muted : P.power, fill: hp == null ? P.muted : P.power, valueColor: hp == null ? P.muted : P.text },
        { label: 'Н/М', v: nm, min: 0, max: 800, num: numText(nm), unit: 'Н·м', accent: nm == null ? P.muted : P.torque, fill: nm == null ? P.muted : P.torque, valueColor: nm == null ? P.muted : P.text },
        { label: 'ЗАРЯД АКБ', note: '12 В', v: batt, min: 0, max: 100, num: numText(batt), unit: '%', accent: bc, fill: bc, valueColor: batteryValueColor(batt) },
    ];
    temps.forEach((r) => {
        const tc = tempColor(r.v, r.kind);
        tiles.push({ label: r.label, v: r.v, min: r.min, max: r.max, redFrom: r.red, num: numText(r.v, d.temp), unit: d.tempU || '°C', accent: tc, fill: tc, valueColor: tempValueColor(r.v, r.kind) });
    });
    tiles.forEach((t, i) => {
        tile(cv, tx[i % 3], ty[Math.floor(i / 3)], tw, th, t);
    });
}

module.exports = { drawBig, tempColor, tempValueColor, batteryColor, batteryValueColor, safeBox, fitSize, PALETTES, TEMP_STOPS };
