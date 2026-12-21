'use strict';
/**
 * ui.js - компоненты отрисовки Pulse Диагностика в стиле BMW M Cockpit / M view:
 * чистый чёрный фон, тёмно-графитовые панели, тонкие белые дуги, красная зона отсечки,
 * фирменные трёхцветные полосы BMW M (голубой / синий / красный) и сдержанная типографика.
 */
const { withAlpha } = require('./kit/canvas');
const { fitText } = require('./kit/text-layout');

const T = {
    name: 'pulse', bg: '#020304', panelTop: '#15181D', panelBottom: '#0B0D10', panelEdge: '#262B33',
    track: '#1A1F27', tick: '#5A6572', text: '#F4F7FB', dim: '#8A96A3',
    accent: '#7FB8FF', accent2: '#E7222E', sel: '#7FB8FF', ok: '#7FB8FF', warn: '#FFB020', crit: '#FF2B36', cold: '#7FB8FF',
    oil: '#FFB020', bar: '#D7001A', marker: '#FFFFFF', glow: '#7FB8FF30',
    ramp: ['#16588E', '#2E6DE0', '#7FB8FF'],
    hotRamp: ['#1F5FD0', '#3D9BFF', '#3D9BFF', '#C04CDC', '#E7222E'],
    stripes: ['#7FB8FF', '#2E6DE0', '#E7222E'],
};
const MBLUE = '#7FB8FF', MDBLUE = '#2E6DE0', MRED = '#E7222E';
const LIME = MBLUE, MINT = '#7FB8FF', AMBER = '#FFB020', CORAL = '#FF2B36', IVORY = '#F4F7FB', BLUE = '#4E8DF5';

const toneColor = (tone) => ({ ok: MBLUE, accent: MBLUE, warn: AMBER, crit: CORAL, dim: T.dim, cold: MBLUE }[tone] || T.dim);
const isNum = (x) => typeof x === 'number' && isFinite(x);

/* ---------- базовые элементы ---------- */
function text(cv, s, x, y, size, color, opts) { return cv.text(String(s == null ? '' : s), x, y, size, color || IVORY, opts || {}); }
function label(cv, s, x, y, color, size, align, spacing) {
    return cv.text(String(s).toUpperCase(), x, y, size || 12, color || T.dim, { font: 'bold', spacing: spacing == null ? 1.0 : spacing, align: align || 'left' });
}
function fit(cv, s, size, width, opts) { return fitText(cv, s, size, width, opts); }

/** Три фирменные полосы BMW M: голубая, синяя, красная. */
function mStripes(cv, x, y, scale) {
    const k = scale || 1;
    [[MBLUE, 0], [MDBLUE, 7], [MRED, 14]].forEach(([c, dx]) => {
        cv.fill([[x + (dx + 4) * k, y], [x + (dx + 8.5) * k, y], [x + (dx + 2.5) * k, y + 12 * k], [x + (dx - 2) * k, y + 12 * k]], c);
    });
    return x + 25 * k;
}

function pill(cv, x, y, w, h, textValue, color, opts) {
    const o = opts || {}, fill = o.fill == null ? 0.1 : o.fill, r = o.round == null ? 3 : o.round;
    cv.roundRect(x, y, w, h, r, withAlpha(color, fill));
    cv.strokeRoundRect(x, y, w, h, r, 1, withAlpha(color, 0.55));
    cv.text(String(textValue).toUpperCase(), x + w / 2, y + h / 2 + (o.size || 12) * 0.35, o.size || 12, color, { font: 'bold', spacing: 0.4, align: 'center' });
    return x + w;
}
function pillWidth(cv, s, size) { return cv.textWidth(String(s).toUpperCase(), size || 12, { font: 'bold', spacing: 0.4 }) + 20; }

/** Панель в стиле M Cockpit: мягкий графитовый градиент, тонкая рамка, акцент — полосы M или цветная черта. */
function card(cv, x, y, w, h, opts) {
    const o = opts || {}, r = o.r == null ? 8 : o.r;
    cv.card(x, y, w, h, r, [[0, o.top || T.panelTop], [1, o.bottom || T.panelBottom]]);
    cv.strokeRoundRect(x, y, w, h, r, 1, withAlpha(o.edge || T.panelEdge, o.edgeA == null ? 0.95 : o.edgeA));
    if (o.accent === 'M') mStripes(cv, x + 18, y + 10, 0.72);
    else if (o.accent) cv.roundRect(x + 18, y + 11, 22, 3, 1.5, o.accent);
    return { x: x + 20, y: y + 20, w: w - 40, h: h - 40, right: x + w - 20, bottom: y + h - 16 };
}
function cardTitle(cv, x, y, titleValue, opts) {
    const o = opts || {};
    if (o.accent === 'M') { mStripes(cv, x + 2, y - 11, 0.62); }
    else if (o.accent) cv.roundRect(x, y - 9, 18, 2.5, 1.25, o.accent);
    const off = o.accent ? 26 : 0;
    label(cv, titleValue, x + off, y, o.color || T.dim, o.size || 12, 'left', 1.15);
    return x + off + cv.textWidth(String(titleValue).toUpperCase(), o.size || 12, { font: 'bold', spacing: 1.15 });
}
function grid(cv, x, y, w, h, rows, cols) {
    for (let i = 0; i <= (rows || 3); i++) { const yy = Math.round(y + (h * i) / (rows || 3)) + 0.5; cv.line(x, yy, x + w, yy, 1, withAlpha(T.panelEdge, 0.5)); }
    for (let i = 0; i <= (cols || 6); i++) { const xx = Math.round(x + (w * i) / (cols || 6)) + 0.5; cv.line(xx, y, xx, y + h, 1, withAlpha(T.panelEdge, 0.24)); }
}

/* ---------- дуга / шкала ---------- */
function ring(cv, cx, cy, r, thick, frac, color, opts) {
    const o = opts || {}, a0 = o.a0 == null ? -135 : o.a0, span = o.span == null ? 270 : o.span;
    const f = isNum(frac) ? Math.max(0, Math.min(1, frac)) : 0;
    cv.arc(cx, cy, r - thick, r, a0, a0 + span, withAlpha(T.track, 0.98), { round: true });
    if (o.redFrom != null) {
        const ra = a0 + span * Math.max(0, Math.min(1, o.redFrom));
        cv.arc(cx, cy, r - thick, r, ra, a0 + span, withAlpha(CORAL, 0.28), { round: true });
    }
    if (f > 0.002) cv.arc(cx, cy, r - thick, r, a0, a0 + span * f, color, { round: true });
    if (o.glow && f > 0.002) {
        const ae = a0 + span * f, a = ae * Math.PI / 180, rm = r - thick / 2;
        cv.circle(cx + Math.sin(a) * rm, cy - Math.cos(a) * rm, Math.max(2.5, thick * 0.24), color);
    }
    if (o.ticks) {
        const n = o.ticks === true ? 22 : o.ticks;
        for (let i = 0; i <= n; i++) {
            const a = (a0 + (i / n) * span) * Math.PI / 180, major = i % 5 === 0;
            const ri = r + 5, ro = r + (major ? 12 : 8);
            cv.line(cx + Math.sin(a) * ri, cy - Math.cos(a) * ri, cx + Math.sin(a) * ro, cy - Math.cos(a) * ro, major ? 2 : 1.2, withAlpha(major ? T.dim : T.tick, major ? 0.9 : 0.6));
        }
    }
}
function formatNumber(v, d) { return isNum(v) ? v.toFixed(d == null ? 0 : d) : '--'; }

/* ---------- графики ---------- */
function histPoints(hist, x, y, w, h, opts) {
    const o = opts || {}, now = o.now || Date.now(), windowMs = o.windowMs || 120000;
    const list = (hist || []).filter((p) => p && isNum(p.v) && isNum(p.t) && now - p.t <= windowMs);
    if (list.length < 2) return null;
    let lo = o.min, hi = o.max;
    if (lo == null || hi == null) {
        let mn = Infinity, mx = -Infinity;
        list.forEach((p) => { if (p.v < mn) mn = p.v; if (p.v > mx) mx = p.v; });
        if (o.min == null) lo = mn; if (o.max == null) hi = mx;
    }
    if (hi - lo < 1e-6) { hi = lo + 1; lo -= 1; }
    const t0 = Math.max(now - windowMs, list[0].t), span = Math.max(1, now - t0);
    const pts = list.map((p) => [x + Math.max(0, Math.min(1, (p.t - t0) / span)) * w, y + h - Math.max(0, Math.min(1, (p.v - lo) / (hi - lo))) * h]);
    return { pts, lo, hi, last: list[list.length - 1].v };
}
function sparkline(cv, hist, x, y, w, h, color, opts) {
    const o = opts || {}, r = histPoints(hist, x, y + 2, w, h - 4, o);
    if (!r || !r.pts || !r.pts.length) {
        cv.line(x, y + h - 1, x + w, y + h - 1, 1, withAlpha(T.tick, 0.35));
        if (o.empty) cv.text(o.empty, x + w / 2, y + h / 2 + 5, 12, withAlpha(T.dim, 0.75), { align: 'center' });
        return null;
    }
    const pts = r.pts;
    if (o.fill !== false) cv.fillUnder(pts, y + h, withAlpha(color, o.fillA == null ? 0.09 : o.fillA));
    cv.polyline(pts, o.width || 2, color);
    const e = pts[pts.length - 1];
    cv.circle(e[0], e[1], 4, withAlpha(T.bg, 0.95));
    cv.circle(e[0], e[1], 2.4, color);
    return r;
}
function multiChart(cv, x, y, w, h, series, opts) {
    const o = opts || {}, now = o.now || Date.now(), windowMs = o.windowMs || 120000;
    grid(cv, x, y, w, h, o.rows == null ? 3 : o.rows, o.cols == null ? 6 : o.cols);
    let any = false;
    (series || []).forEach((s) => {
        const hist = typeof s.hist === 'function' ? s.hist() : s.hist;
        const r = sparkline(cv, hist, x, y, w, h, s.color, { now, windowMs, min: s.min, max: s.max, fill: s.fill !== false, fillA: s.fillA == null ? 0.07 : s.fillA, width: s.width || 2 });
        if (r) any = true;
    });
    if (!any && o.empty) cv.text(o.empty, x + w / 2, y + h / 2 + 6, 13, withAlpha(T.dim, 0.75), { align: 'center' });
    return any;
}

/* ---------- тонкая шкала в стиле M ---------- */
function hbar(cv, x, y, w, h, value, min, max, color, opts) {
    const o = opts || {}, f = isNum(value) ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0, r = h / 2;
    cv.roundRect(x, y, w, h, r, withAlpha(T.track, 0.98));
    if (o.redFrom != null) {
        const r0 = Math.max(0, Math.min(1, (o.redFrom - min) / (max - min)));
        cv.roundRect(x + w * r0, y, Math.max(h, w * (1 - r0)), h, r, withAlpha(CORAL, 0.35));
    }
    if (isNum(value) && f > 0.004) {
        const fw = Math.max(h, w * f);
        cv.roundRect(x, y, fw, h, r, color);
        if (o.tick !== false) cv.fillRect(x + fw - 2, y - 2, 2, h + 4, withAlpha('#ffffff', 0.75));
    }
    if (o.zone != null) {
        const zx = x + w * Math.max(0, Math.min(1, (o.zone - min) / (max - min)));
        cv.line(zx, y - 3, zx, y + h + 3, 1, withAlpha(T.text, 0.4));
    }
}

/* ---------- логотип и кнопки ---------- */
function pulseLogo(cv, x, y, w, color) {
    const pts = [[0, 0.58], [0.22, 0.58], [0.31, 0.85], [0.40, 0.58], [0.50, 0.58], [0.60, 0.04], [0.69, 0.98], [0.77, 0.58], [0.86, 0.58], [0.92, 0.72], [1, 0.72]]
        .map((p) => [x + p[0] * w, y + p[1] * 30]);
    cv.polyline(pts, 2.6, color || IVORY);
    return pts[pts.length - 1][0];
}
function button(cv, x, y, w, h, labelTextValue, run, opts) {
    const o = opts || {}, c = o.color || MBLUE, active = !o.disabled, r = o.r || 4;
    if (o.primary) {
        cv.roundRect(x, y, w, h, r, active ? withAlpha(MDBLUE, 0.95) : withAlpha(T.track, 0.9));
        cv.strokeRoundRect(x, y, w, h, r, 1, withAlpha(active ? MBLUE : T.tick, active ? 0.9 : 0.4));
    } else {
        cv.roundRect(x, y, w, h, r, withAlpha(T.track, 0.75));
        cv.strokeRoundRect(x, y, w, h, r, 1, withAlpha(c, active ? 0.55 : 0.2));
    }
    cv.text(labelTextValue, x + w / 2, y + h / 2 + (o.size || 14) * 0.36, o.size || 14, active ? IVORY : withAlpha(T.dim, 0.55), { font: 'bold', spacing: 0.3, align: 'center' });
    if (active && run && cv.own && cv.target) cv.target(x, y, w, h, run, o.key || labelTextValue, r);
    return x + w;
}

/* ---------- круг перегрузок ---------- */
function frictionCircle(cv, cx, cy, r, gLong, gLat, trail, opts) {
    const o = opts || {}, max = o.max || 1.5;
    cv.circle(cx, cy, r, withAlpha('#000000', 0.55));
    cv.arc(cx, cy, r - 1.5, r, 0, 360, withAlpha(T.panelEdge, 1));
    for (let i = 0; i < 36; i++) {
        const a = (i / 36) * 360 * Math.PI / 180, major = i % 9 === 0, ri = r - (major ? 10 : 5);
        cv.line(cx + Math.sin(a) * ri, cy - Math.cos(a) * ri, cx + Math.sin(a) * (r - 1), cy - Math.cos(a) * (r - 1), major ? 1.8 : 1, withAlpha(major ? T.dim : T.tick, major ? 0.8 : 0.55));
    }
    for (const g of [0.5, 1.0, 1.5]) {
        const rr = r * (g / max);
        if (rr <= r) cv.arc(cx, cy, rr - 1, rr + 1, 0, 360, withAlpha(T.tick, g === 1 ? 0.55 : 0.3));
    }
    cv.line(cx - r + 3, cy, cx + r - 3, cy, 1, withAlpha(T.tick, 0.35));
    cv.line(cx, cy - r + 3, cx, cy + r - 3, 1, withAlpha(T.tick, 0.35));
    label(cv, 'Перед', cx, cy - r - 12, T.dim, 10, 'center', 1.0);
    label(cv, 'Зад', cx, cy + r + 22, T.dim, 10, 'center', 1.0);
    label(cv, 'Слева', cx - r - 14, cy + 5, T.dim, 10, 'right', 1.0);
    label(cv, 'Справа', cx + r + 16, cy + 5, T.dim, 10, 'left', 1.0);
    const toXY = (gl, gt) => [cx + Math.max(-1.06, Math.min(1.06, gt / max)) * r, cy - Math.max(-1.06, Math.min(1.06, gl / max)) * r];
    const pts = (trail || []).filter((p) => p && isNum(p[0]) && isNum(p[1])).map((p) => toXY(p[1], p[0]));
    if (pts.length > 1) cv.polyline(pts, 1.8, withAlpha(MBLUE, 0.75));
    if (isNum(gLong) && isNum(gLat)) {
        const p = toXY(gLong, gLat);
        cv.circle(p[0], p[1], 11, withAlpha(MRED, 0.25));
        cv.circle(p[0], p[1], 5.5, MRED);
        cv.circle(p[0], p[1], 2.2, '#FFFFFF');
    }
    return { toXY };
}

module.exports = {
    T, MBLUE, MDBLUE, MRED, LIME, MINT, AMBER, CORAL, IVORY, BLUE, toneColor, isNum, text, label, fit, pill, pillWidth, card, cardTitle, grid, mStripes,
    ring, formatNumber, histPoints, sparkline, multiChart, hbar, pulseLogo, button, frictionCircle,
};
