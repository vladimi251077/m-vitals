'use strict';
/**
 * engine_view.js - an OEM-precise, animated top view of a BMW-style inline-6 turbo
 * engine in the Pulse Diagnostics "BMW M Cockpit" restyle: black bay, graphite
 * machined metal, white scale lines, M light blue / dark blue / red accent stripes,
 * amber warnings and red redline. Drawn in pure canvas commands.
 *
 *   const EV = require('./engine_view');
 *   EV.drawEngine(cv, x, y, w, h, {
 *       rpm: 3800, coolant: 92, oil: 96, torque: 420, power: 210,
 *       running: true, tempColor: null,
 *   }, { now: Date.now(), redline: 7000, accent: '#7FB8FF', label: 'ДВИГАТЕЛЬ' });
 *
 * Coordinates: the design is a 600 x 260 card. It is uniformly scaled to fit
 * (x, y, w, h) and centred, so every shape and every label stays inside the
 * rectangle. Engine parts live in the 408 x 188 bay rect. Nothing is loaded,
 * nothing is stored, nothing outside cv is touched.
 *
 * Options:
 *   now       ms time for animation (deterministic: same now + data = same frame)
 *   redline   rpm where the red zone starts (default 7000; scale top = redline + 800,
 *             rounded up to 1000, as in kit/runtime/engine.js)
 *   accent    data-accent colour; default M light blue '#7FB8FF'
 *   label     header text, default 'ДВИГАТЕЛЬ'; pass false or '' to omit it when
 *             the surrounding card draws its own title
 *
 * Visible text is Russian. Digits are drawn with the 'num' atlas; the module
 * never passes letters or dashes to that font. All text is literal (no i18n).
 * Node 8 friendly: no optional chaining, nullish operator, object spread, DOM,
 * canvas.js or kit require.
 */

const ENGINE_COLORS = {
    bg: '#000000',
    panelTop: '#14171B',
    panelBottom: '#0A0C0F',
    panelEdge: '#2A2F35',
    track: '#171B20',
    text: '#F5F7FA',
    dim: '#9BA3AB',
    tick: '#747C85',
    // BMW M Cockpit: light blue / dark blue / red, white scale, amber warnings
    blue: '#7FB8FF',
    blueDeep: '#2E6DE0',
    red: '#E7222E',
    amber: '#FFB020',
    white: '#F5F7FA',
    cold: '#7FB8FF',
    normal: '#F5F7FA',
    hot: '#FFB020',
    crit: '#E7222E',
    // dark graphite surfaces and neutral metal (not part of the app chrome)
    bayTop: '#14171B',
    bayBottom: '#070809',
    bayEdge: '#2A2F35',
    block: '#242A30',
    blockHi: '#30363D',
    cover: '#2D333A',
    coverHi: '#3A4149',
    coverLo: '#191D22',
    metal: '#AEB6BF',
    metalDim: '#59616A',
    rubber: '#0B0D10',
    oil: '#FFB020',
};

/* ---------- tiny pure helpers (local copies: no kit require) ---------- */
const C = ENGINE_COLORS;
const RAD = Math.PI / 180;

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function isNum(v) { return typeof v === 'number' && isFinite(v); }
function mod(a, n) { return ((a % n) + n) % n; }

function rgbOf(c) {
    if (Array.isArray(c)) {
        const a = c.length === 4 ? c[3] : 255;
        return [c[0] | 0, c[1] | 0, c[2] | 0, a];
    }
    let s = String(c).replace('#', '');
    if (s.length === 3) s = s.charAt(0) + s.charAt(0) + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2);
    return [parseInt(s.slice(0, 2), 16) | 0, parseInt(s.slice(2, 4), 16) | 0,
        parseInt(s.slice(4, 6), 16) | 0, s.length >= 8 ? parseInt(s.slice(6, 8), 16) | 0 : 255];
}
function h2(v) {
    v = Math.round(clamp(v, 0, 255));
    return (v < 16 ? '0' : '') + v.toString(16);
}
/** '#rrggbb' plus alpha -> '#rrggbbaa' (or back to six digits for opaque). */
function withA(c, a) {
    const v = rgbOf(c);
    if (a == null) return '#' + h2(v[0]) + h2(v[1]) + h2(v[2]) + (v[3] < 255 ? h2(v[3]) : '');
    const aa = Math.round(clamp(a, 0, 1) * 255);
    return '#' + h2(v[0]) + h2(v[1]) + h2(v[2]) + (aa < 255 ? h2(aa) : '');
}
function mixColor(a, b, t) {
    const A = rgbOf(a), B = rgbOf(b), k = clamp(t, 0, 1);
    return '#' + h2(A[0] + (B[0] - A[0]) * k) + h2(A[1] + (B[1] - A[1]) * k) + h2(A[2] + (B[2] - A[2]) * k);
}
function safeColor(c, fallback) {
    if (typeof c === 'string' && /^#?[0-9a-f]{3,8}$/i.test(c)) return c.charAt(0) === '#' ? c : '#' + c;
    if (Array.isArray(c) && c.length >= 3) return c;
    return fallback;
}
function pt(cx, cy, r, deg) {
    return [cx + Math.sin(deg * RAD) * r, cy - Math.cos(deg * RAD) * r];
}

/* ---------- layout ---------- */
const BASE_W = 600, BASE_H = 260;
const BAY = { x: 14, y: 34, w: 408, h: 188 };
const GAUGE = { cx: 510, cy: 96, r0: 49, r1: 53.5, a0: -120, a1: 120 };
const TEMP_BOX = { x: 442, top: 144, w: 142 };
const FOOT = { line: 226, base: 244 };

/**
 * Where everything goes for a given rectangle. Useful to a caller that wants
 * to sit its own bits next to the illustration, or to align a card title.
 */
function engineLayout(x, y, w, h) {
    const s = Math.min(w / BASE_W, h / BASE_H);
    const ox = x + (w - BASE_W * s) / 2;
    const oy = y + (h - BASE_H * s) / 2;
    const box = function (bx, by, bw, bh) {
        return { x: ox + bx * s, y: oy + by * s, w: bw * s, h: bh * s };
    };
    return {
        scale: s, ox: ox, oy: oy,
        x: ox, y: oy, w: BASE_W * s, h: BASE_H * s,
        bay: box(BAY.x, BAY.y, BAY.w, BAY.h),
        gauge: {
            cx: ox + GAUGE.cx * s, cy: oy + GAUGE.cy * s,
            r0: GAUGE.r0 * s, r1: GAUGE.r1 * s, a0: GAUGE.a0, a1: GAUGE.a1,
        },
        temps: box(TEMP_BOX.x, TEMP_BOX.top, TEMP_BOX.w, BAY.y + BAY.h - TEMP_BOX.top),
        footer: { lineY: oy + FOOT.line * s, baseline: oy + FOOT.base * s },
    };
}

/* ---------- text ---------- */
function T(cv, str, x, y, size, color, font, align, spacing) {
    return cv.text(String(str), x, y, size, color, {
        font: font || 'label', align: align || 'left', spacing: spacing || 0, literal: true,
    });
}
function wOf(cv, str, size, font, spacing) {
    return cv.textWidth(String(str), size, { font: font || 'label', spacing: spacing || 0, literal: true });
}
function N(cv, val, x, y, size, color, align) {
    return T(cv, val, x, y, size, color, 'num', align, 0);
}

/* ---------- temperature / rpm state ---------- */
function tempState(data) {
    const cool = isNum(data.coolant) ? data.coolant : null;
    const oil = isNum(data.oil) ? data.oil : null;
    let key = 'normal';
    if ((cool !== null && cool >= 116) || (oil !== null && oil >= 136)) key = 'crit';
    else if ((cool !== null && cool >= 108) || (oil !== null && oil >= 124)) key = 'hot';
    else if ((cool !== null && cool < 58) || (oil !== null && oil < 48)) key = 'cold';
    let color = C.normal;
    if (key === 'cold') color = C.cold;
    else if (key === 'hot') color = C.hot;
    else if (key === 'crit') color = C.crit;
    if (data.tempColor !== undefined && data.tempColor !== null) color = safeColor(data.tempColor, color);
    return { key: key, color: color, coolant: cool, oil: oil };
}
function tempColor(v, kind) {
    if (!isNum(v)) return C.dim;
    const warn = kind === 'oil' ? 116 : 105;
    const crit = kind === 'oil' ? 130 : 114;
    const cold = kind === 'oil' ? 58 : 68;
    if (v >= crit) return C.red;
    if (v >= warn) return C.amber;
    if (v < cold) return C.blue;
    return C.normal;
}
/* ---------- a few reusable drawing snippets ---------- */
function slashes(cv, X, Y, S, x, y, color, scale, alpha) {
    const k = scale;
    const a = alpha == null ? 1 : alpha;
    const cols = Array.isArray(color) ? color : [color, color, color];
    [[0, 0, 0.9], [9, -1, 0.9], [18, -2, 0.9]].forEach(function (s, i) {
        const bx = x + s[0] * k;
        cv.fill([[X(bx), Y(y)], [X(bx + 4.5 * k), Y(y - 0.5 * k)],
            [X(bx + 1.3 * k), Y(y + 13 * k)], [X(bx - 3.2 * k), Y(y + 13.5 * k)]],
        withA(cols[i % cols.length], s[2] * a));
    });
}
function pill(cv, X, Y, S, right, top, text, color, size) {
    const tw = wOf(cv, text, S(size), 'bold', S(0.45));
    const pw = tw + S(24), ph = S(17), px = right - pw, py = top;
    cv.roundRect(px, py, pw, ph, S(8.5), withA(color, 0.12));
    cv.strokeRoundRect(px, py, pw, ph, S(8.5), Math.max(1, S(1)), withA(color, 0.48));
    cv.circle(px + S(8.5), py + ph / 2, S(2.3), color);
    T(cv, text, px + S(15), py + ph / 2 + S(size) * 0.35, S(size), color, 'bold', 'left', S(0.45));
    return px;
}
function pulley(cv, X, Y, S, cx, cy, r, angle, warm) {
    cv.circle(X(cx), Y(cy), S(r), '#15191D');
    cv.circle(X(cx), Y(cy), S(r - 1.2), '#262C32');
    cv.arc(X(cx), Y(cy), S(r - 2.4), S(r - 0.8), 0, 360, withA('#8E969E', 0.62));
    cv.circle(X(cx), Y(cy), S(3.2), '#0A0C0F');
    const spokes = r > 14 ? 4 : 3;
    for (let i = 0; i < spokes; i++) {
        const a = angle + (360 / spokes) * i;
        const p1 = pt(cx, cy, 3.4, a), p2 = pt(cx, cy, r - 4.2, a);
        cv.line(X(p1[0]), Y(p1[1]), X(p2[0]), Y(p2[1]), Math.max(1, S(1.3)), withA('#C6CDD4', 0.4));
    }
    cv.arc(X(cx), Y(cy), S(r - 4.2), S(r - 2.6), 0, 360, withA(warm, 0.24));
}

/* ---------- state of the engine illustration ---------- */
function drawEngine(cv, x, y, w, h, data, opts) {
    if (!cv || !(w > 0) || !(h > 0)) return null;
    data = data || {};
    opts = opts || {};
    const L = engineLayout(x, y, w, h);
    const k = L.scale;
    const S = function (v) { return v * k; };
    const X = function (v) { return L.ox + v * k; };
    const Y = function (v) { return L.oy + v * k; };
    // engine parts are drawn in the bay's local 408 x 188 coordinates (origin top-left of the bay)
    const EX = function (v) { return L.ox + (v + BAY.x) * k; };
    const EY = function (v) { return L.oy + (v + BAY.y) * k; };
    const now = isNum(opts.now) ? opts.now : 0;
    const accent = safeColor(opts.accent, C.blue);
    const ts = tempState(data);

    const redline = clamp(isNum(opts.redline) && opts.redline > 0 ? opts.redline : 7000, 1000, 12000);
    const scaleMax = Math.max(1000, Math.ceil((redline + 800) / 1000) * 1000);
    const rpmRaw = isNum(data.rpm) ? Math.max(0, data.rpm) : null;
    const runFlag = !(data.running === false || data.running === 0 ||
        data.running === 'off' || data.running === 'ЗАГЛУШЕН');
    const active = rpmRaw !== null && rpmRaw > 0 && runFlag;
    const crank = active ? (now / 1000) * (rpmRaw / 60) * 360 : 0;
    const heat = ts.color;
    const hot = ts.key === 'hot' || ts.key === 'crit';
    const cold = ts.key === 'cold';
    const dormant = active ? 1 : 0.48;

    let statusText = 'ЗАГЛУШЕН', statusColor = C.dim;
    if (runFlag && rpmRaw !== null && rpmRaw > 0) {
        if (ts.key === 'crit') { statusText = 'ПЕРЕГРЕВ'; statusColor = C.red; }
        else if (ts.key === 'hot') { statusText = 'НАГРЕВ'; statusColor = C.amber; }
        else if (ts.key === 'cold') { statusText = 'ПРОГРЕВ'; statusColor = C.cold; }
        else { statusText = 'РАБОТАЕТ'; statusColor = C.text; }
    }

    /* ---------- header ---------- */
    const defaultLabel = opts.label === false ? '' : (opts.label == null ? 'ДВИГАТЕЛЬ' : String(opts.label));
    const statusSize = 9.5;
    const statusW = wOf(cv, statusText, S(statusSize), 'bold', S(0.45)) + S(24);
    const pillLeft = X(BASE_W - 14) - statusW;
    if (defaultLabel) {
        slashes(cv, X, Y, S, 16, 10, [C.blue, C.blueDeep, C.red], 0.7, dormant);
        let ts2 = 12, title = defaultLabel;
        const maxW = pillLeft - X(44) - S(12);
        let tw = wOf(cv, title, S(ts2), 'bold', S(1.35));
        while (tw > maxW && ts2 > 8) { ts2 -= 0.5; tw = wOf(cv, title, S(ts2), 'bold', S(1.35)); }
        let cut = false;
        while (tw > maxW && title.length > 1) {
            title = title.slice(0, -1);
            cut = true;
            tw = wOf(cv, title + '…', S(ts2), 'bold', S(1.35));
        }
        if (cut) title += '…';
        if (tw > maxW) title = '';
        T(cv, title, X(44), Y(22), S(ts2), C.text, 'bold', 'left', S(1.35));
    }
    pill(cv, X, Y, S, X(BASE_W - 14), Y(7), statusText, statusColor, statusSize);

    /* ---------- bay background ---------- */
    cv.card(X(BAY.x), Y(BAY.y), S(BAY.w), S(BAY.h), S(10),
        [[0, C.bayTop], [0.58, '#0B0D0F'], [1, C.bayBottom]]);
    cv.strokeRoundRect(X(BAY.x), Y(BAY.y), S(BAY.w), S(BAY.h), S(10), Math.max(1, S(1)), withA(C.bayEdge, 0.8));
    cv.line(X(BAY.x + 12), Y(BAY.y + 1), X(BAY.x + BAY.w - 12), Y(BAY.y + 1), Math.max(1, S(1)), withA('#FFFFFF', 0.12));
    // quiet carbon weave in the bay floor
    for (let gy = BAY.y + 10; gy < BAY.y + BAY.h - 8; gy += 16) {
        for (let gx = BAY.x + 9; gx < BAY.x + BAY.w - 10; gx += 26) {
            cv.line(X(gx), Y(gy), X(gx + 6), Y(gy + 6), Math.max(0.6, S(0.8)), withA('#FFFFFF', 0.022));
        }
    }
    // ground shadow, so the block sits above the bay floor
    cv.roundRect(EX(62), EY(139), S(312), S(23), S(12), withA('#000000', 0.34));
    cv.roundRect(EX(298), EY(150), S(98), S(36), S(18), withA('#000000', 0.3));

    /* ---------- ambient heat / cold glow ---------- */
    if (active || cold || hot) {
        const ga = active ? 1 : 0.35;
        if (cold) {
            cv.roundRect(EX(96), EY(7), S(246), S(45), S(16), withA(heat, 0.045 * ga));
            cv.roundRect(EX(330), EY(102), S(58), S(80), S(22), withA(heat, 0.022 * ga));
        } else if (hot) {
            cv.roundRect(EX(64), EY(46), S(312), S(96), S(20), withA(heat, 0.042 * ga));
            cv.roundRect(EX(112), EY(132), S(280), S(52), S(26), withA(heat, 0.012 * ga));
            cv.roundRect(EX(132), EY(140), S(240), S(38), S(19), withA(heat, 0.02 * ga));
        } else {
            cv.roundRect(EX(64), EY(46), S(312), S(96), S(20), withA(heat, 0.03 * ga));
        }
    }

    /* ---------- intake manifold (cold side, top) ---------- */
    const cyl = [124, 156, 192, 224, 260, 292];       // six cylinders, three visibly paired
    const pairStart = [124, 192, 260];
    // plenum
    cv.roundRect(EX(103), EY(13), S(231), S(28), S(10), '#0A0D10');
    cv.roundRect(EX(104), EY(11), S(229), S(28), S(10), '#343A41');
    cv.roundRect(EX(107), EY(13), S(223), S(24), S(8), '#20252B');
    cv.line(EX(114), EY(14.5), EX(324), EY(14.5), Math.max(1, S(1.2)), withA('#FFFFFF', 0.2));
    cv.line(EX(114), EY(20), EX(324), EY(20), Math.max(0.7, S(1)), withA('#FFFFFF', 0.08));
    cv.strokeRoundRect(EX(104), EY(11), S(229), S(28), S(10), Math.max(1, S(1)), withA('#FFFFFF', 0.14));
    // end caps and a small M-style slash badge (no text, so no language issue)
    cv.roundRect(EX(102), EY(14), S(9), S(23), S(4), '#353B42');
    cv.roundRect(EX(326), EY(14), S(9), S(23), S(4), '#353B42');
    [[0, C.blue, 0.95], [1, C.blueDeep, 0.95], [2, C.red, 0.95]].forEach(function (b, i) {
        const bx = 311 + i * 5;
        cv.fill([[EX(bx), EY(16.5)], [EX(bx + 3.2), EY(15.8)], [EX(bx + 1.4), EY(30.5)], [EX(bx - 1.8), EY(31.2)]], withA(b[1], b[2] * dormant));
    });
    // six runners into the head (the cover hides their ends)
    for (let i = 0; i < 6; i++) {
        const cx = cyl[i];
        cv.polyline([[EX(cx), EY(37)], [EX(cx - 2.4), EY(44)], [EX(cx), EY(52)]], Math.max(4, S(8)), '#0A1115');
        cv.polyline([[EX(cx), EY(37)], [EX(cx - 2.4), EY(44)], [EX(cx), EY(52)]], Math.max(3, S(5.2)), '#31373E');
        cv.line(EX(cx - 3), EY(40), EX(cx - 1), EY(48), Math.max(0.8, S(1.2)), withA('#FFFFFF', 0.22));
        cv.circle(EX(cx), EY(37.5), S(4.7), '#3A4046');
        cv.circle(EX(cx), EY(37.5), S(3.1), '#0D1013');
        if (cold && active) cv.arc(EX(cx), EY(37.5), S(4.2), S(5.1), 0, 360, withA(C.cold, 0.5));
    }
    // fuel rail, a thin machined line over the ports
    cv.roundRect(EX(116), EY(42.5), S(206), S(3.6), S(1.8), '#767F88');
    cv.line(EX(120), EY(43.5), EX(318), EY(43.5), Math.max(0.7, S(0.9)), withA('#FFFFFF', 0.35));

    /* ---------- front accessory drive (left) ---------- */
    cv.roundRect(EX(57), EY(56), S(41), S(80), S(8), '#24292F');
    cv.strokeRoundRect(EX(57), EY(56), S(41), S(80), S(8), Math.max(1, S(1)), withA('#FFFFFF', 0.15));
    for (let i = 0; i < 3; i++) cv.line(EX(65 + i * 9), EY(62), EX(65 + i * 9), EY(128), Math.max(0.7, S(1)), withA('#7F8890', 0.3));
    // serpentine belt loop
    const belt = [[66, 141], [43, 144], [32, 133], [38, 101], [56, 79], [68, 67], [80, 79], [86, 108], [84, 125], [75, 137], [66, 141]];
    cv.polyline(belt.map(function (p) { return [EX(p[0]), EY(p[1])]; }), Math.max(3, S(5.4)), '#070C0F');
    cv.polyline(belt.map(function (p) { return [EX(p[0]), EY(p[1])]; }), Math.max(1, S(1.1)), withA('#7F8890', 0.45));
    // rotating pulleys: belt speed gives each a different angular speed
    const beltDir = -crank;
    pulley(cv, EX, EY, S, 66, 124, 17, beltDir, accent);
    pulley(cv, EX, EY, S, 68, 78, 11, beltDir * (17 / 11), C.blue);
    pulley(cv, EX, EY, S, 44, 134, 10, beltDir * (17 / 10), C.blue);
    pulley(cv, EX, EY, S, 48, 100, 7.5, beltDir * (17 / 7.5), C.blue);
    // tensioner bracket
    cv.circle(EX(48), EY(100), S(2), '#B8C0C7');
    cv.line(EX(48), EY(100), EX(54), EY(89), Math.max(1, S(1.4)), withA('#B8C0C7', 0.5));

    /* ---------- block / head ---------- */
    cv.roundRect(EX(74), EY(58), S(288), S(74), S(9), C.block);
    cv.roundRect(EX(76), EY(60), S(284), S(17), S(7), C.blockHi);
    cv.strokeRoundRect(EX(74), EY(58), S(288), S(74), S(9), Math.max(0.8, S(1)), withA('#FFFFFF', 0.14));
    cv.line(EX(82), EY(60.5), EX(354), EY(60.5), Math.max(1, S(1.3)), withA('#FFFFFF', 0.3));
    cv.line(EX(80), EY(129.5), EX(356), EY(129.5), Math.max(1, S(1.8)), withA('#000000', 0.5));
    // clean machined exhaust-side ledge (no radiator-like fins)
    cv.line(EX(334), EY(92), EX(356), EY(92), Math.max(0.7, S(1)), withA('#FFFFFF', 0.14));
    cv.line(EX(334), EY(116), EX(356), EY(116), Math.max(0.7, S(1)), withA('#FFFFFF', 0.1));
    cv.roundRect(EX(338), EY(100), S(12), S(8), S(2), '#12161A');
    cv.roundRect(EX(340), EY(102), S(8), S(4), S(1), withA('#8E969E', 0.45));
    // engine mount pads
    cv.roundRect(EX(84), EY(130), S(22), S(9), S(4), '#111920');
    cv.roundRect(EX(336), EY(130), S(20), S(9), S(4), '#111920');
    // oil pan shadow under the block
    cv.line(EX(82), EY(133), EX(352), EY(133), Math.max(2, S(3)), withA('#000000', 0.45));

    /* ---------- valve cover ---------- */
    const cover = { x: 100, y: 50, w: 226, h: 58 };
    cv.roundRect(EX(cover.x + 2), EY(cover.y + 3), S(cover.w), S(cover.h), S(9), withA('#000000', 0.38));
    cv.roundRect(EX(cover.x), EY(cover.y), S(cover.w), S(cover.h), S(9), C.cover);
    cv.roundRect(EX(cover.x + 2), EY(cover.y + 1.5), S(cover.w - 4), S(cover.h - 4), S(7.5), C.coverHi);
    cv.line(EX(cover.x + 7), EY(cover.y + 2.7), EX(cover.x + cover.w - 7), EY(cover.y + 2.7), Math.max(1, S(1.2)), withA('#C3D1DB', 0.28));
    cv.line(EX(cover.x + 6), EY(cover.y + cover.h - 2.5), EX(cover.x + cover.w - 6), EY(cover.y + cover.h - 2.5), Math.max(1, S(1.3)), withA('#000000', 0.5));
    cv.strokeRoundRect(EX(cover.x), EY(cover.y), S(cover.w), S(cover.h), S(9), Math.max(1, S(1)), withA('#FFFFFF', 0.2));
    // ribs between the six coil packs (timeless longitudinal valve-cover look)
    const ribs = [140, 174, 208, 242, 276];
    for (let i = 0; i < ribs.length; i++) {
        const rx = ribs[i];
        cv.fillRect(EX(rx - 1), EY(55), S(2.2), S(31), withA('#858D95', 0.62));
        cv.fillRect(EX(rx + 1.2), EY(55), S(1), S(31), withA('#060809', 0.65));
        cv.fillRect(EX(rx - 1), EY(55), S(0.7), S(31), withA('#FFFFFF', 0.32));
    }
    // bolts
    [[105, 54], [321, 54], [105, 104], [321, 104]].forEach(function (b) {
        cv.circle(EX(b[0]), EY(b[1]), S(1.8), '#0A1014');
        cv.circle(EX(b[0]), EY(b[1]), S(1.1), withA('#8EA0AC', 0.65));
    });
    // oil filler cap (amber ring makes it readable at a glance)
    cv.circle(EX(108), EY(66), S(5.4), '#0A0C0F');
    cv.circle(EX(108), EY(66), S(4.8), '#2A2217');
    cv.arc(EX(108), EY(66), S(4.2), S(5.3), 0, 360, withA(C.oil, active ? 0.95 : 0.55));
    for (let i = 0; i < 3; i++) {
        const a = i * 120, p1 = pt(108, 66, 1.3, a), p2 = pt(108, 66, 3.6, a);
        cv.line(EX(p1[0]), EY(p1[1]), EX(p2[0]), EY(p2[1]), Math.max(0.7, S(1)), withA('#0A0805', 0.8));
    }
    // small M tricolour badge at the rear of the cover
    [[0, C.blue], [1, C.blueDeep], [2, C.red]].forEach(function (b) {
        const bx = 306 + b[0] * 4.2;
        cv.fill([[EX(bx), EY(55.5)], [EX(bx + 2.8), EY(55)], [EX(bx + 2.4), EY(63)], [EX(bx - 0.4), EY(63.5)]], withA(b[1], 0.92 * dormant));
    });

    // ignition coil packs
    for (let i = 0; i < 6; i++) {
        const cx = cyl[i], cy = 65;
        const phase = active ? mod(crank - [0, 4, 2, 5, 1, 3][i] * 120, 720) : 720;
        const flash = active ? Math.max(0, 1 - phase / 95) : 0;             // just fired
        const pre = active && phase > 655 ? (phase - 655) / 65 * 0.28 : 0;  // charging
        const spark = Math.max(flash, pre);
        if (spark > 0.01) {
            cv.circle(EX(cx), EY(cy), S(8.5 + flash * 3), withA(flash > 0.6 ? C.text : C.blue, 0.08 * spark));
            cv.circle(EX(cx), EY(cy), S(6.6), withA(C.blue, 0.18 * spark));
        }
        cv.roundRect(EX(cx - 8), EY(cy - 7.5), S(16), S(14.5), S(3.2), '#090C0E');
        cv.roundRect(EX(cx - 7), EY(cy - 6.7), S(14), S(12.8), S(2.6), '#333A42');
        cv.arc(EX(cx), EY(cy), S(4.5), S(5.6), 0, 360, withA('#9AA2AA', 0.55));
        cv.circle(EX(cx), EY(cy), S(4.1), '#111519');
        cv.circle(EX(cx), EY(cy), S(2.5), spark > 0.55 ? C.text : '#5B636B');
        cv.line(EX(cx - 5), EY(cy - 4), EX(cx + 3), EY(cy - 4.5), Math.max(0.7, S(0.9)), withA('#FFFFFF', 0.3));
        cv.fillRect(EX(cx - 3), EY(cy + 7), S(6), S(2.4), '#0C1216');
        // tiny connector/wire into the cover
        cv.line(EX(cx + 7), EY(cy + 6), EX(cx + 11), EY(cy + 9), Math.max(0.8, S(1.1)), withA('#060A0D', 0.85));
    }

    // three paired cylinder plates, each with two moving pistons
    for (let g = 0; g < 3; g++) {
        const a = pairStart[g], b = cyl[g * 2 + 1];
        cv.roundRect(EX(a - 10), EY(86), S(b - a + 34), S(18), S(4), '#12161A');
        cv.strokeRoundRect(EX(a - 10), EY(86), S(b - a + 34), S(18), S(4), Math.max(0.7, S(0.9)), withA('#FFFFFF', 0.16));
        cv.fillRect(EX(a - 5), EY(86.5), S(4), S(1.2), withA(C.blue, 0.5));
        cv.fillRect(EX(b + 21), EY(86.5), S(4), S(1.2), withA(C.red, 0.5));
    }
    for (let i = 0; i < 6; i++) {
        const cx = cyl[i], group = i >> 1;
        const phase = group === 0 ? 0 : group === 1 ? 120 : 240;
        const bounce = active ? Math.sin((crank + phase) * RAD) * 2.3 : 0;
        cv.roundRect(EX(cx - 6.5), EY(89), S(13), S(13), S(3), '#060809');
        cv.strokeRoundRect(EX(cx - 6.5), EY(89), S(13), S(13), S(3), Math.max(0.6, S(0.8)), withA('#FFFFFF', 0.2));
        cv.arc(EX(cx), EY(95.5 + bounce), S(3.1), S(4.2), 0, 360, withA('#C7CFD6', 0.4));
        cv.circle(EX(cx), EY(95.5 + bounce), S(3.4), '#565F68');
        cv.circle(EX(cx - 1), EY(94.7 + bounce), S(1.4), withA('#FFFFFF', 0.6));
    }

    /* ---------- turbocharger + downpipe + charge pipe (hot side, bottom) ---------- */
    // exhaust primaries under the block, collecting into the turbine
    for (let i = 0; i < 6; i++) {
        const hx = cyl[i];
        cv.line(EX(hx), EY(132), EX(hx + 2), EY(142), Math.max(2, S(3.6)), '#0A0D10');
        cv.line(EX(hx), EY(132), EX(hx + 2), EY(142), Math.max(1, S(2)), '#2D333A');
        cv.line(EX(hx - 0.6), EY(133), EX(hx + 1.2), EY(140), Math.max(0.7, S(1)), withA('#FFFFFF', 0.2));
    }
    cv.polyline([[EX(116), EY(143)], [EX(318), EY(146)], [EX(328), EY(154)]], Math.max(4, S(7.4)), '#0A0D10');
    cv.polyline([[EX(116), EY(143)], [EX(318), EY(146)], [EX(328), EY(154)]], Math.max(2.6, S(5.2)), '#242A30');
    cv.polyline([[EX(118), EY(142.2)], [EX(316), EY(145.2)]], Math.max(0.7, S(1)), withA(hot ? C.amber : '#FFFFFF', hot ? 0.4 : 0.22));
    // turbine -> exhaust downpipe
    const dpipe = [[343, 170], [365, 175], [388, 170], [398, 162]];
    cv.polyline(dpipe.map(function (p) { return [EX(p[0]), EY(p[1])]; }), Math.max(7, S(12)), withA(heat, (hot ? 0.13 : 0.04) * (active ? 1 : 0.3)));
    cv.polyline(dpipe.map(function (p) { return [EX(p[0]), EY(p[1])]; }), Math.max(5, S(8.5)), '#080B0D');
    cv.polyline(dpipe.map(function (p) { return [EX(p[0]), EY(p[1])]; }), Math.max(3, S(5.8)), '#22262B');
    cv.polyline(dpipe.map(function (p) { return [EX(p[0]), EY(p[1])]; }), Math.max(0.8, S(1.3)), withA('#FFFFFF', 0.28));
    // flange joints
    [[365, 175], [398, 162]].forEach(function (p) {
        cv.circle(EX(p[0]), EY(p[1]), S(5.1), '#0D1013');
        cv.arc(EX(p[0]), EY(p[1]), S(3.9), S(5.2), 0, 360, withA('#8E969E', 0.6));
    });
    // turbine casing: a proper volute scroll, not a wheel
    const TY = 160, CYc = 142;
    cv.circle(EX(331), EY(TY), S(23), '#0C0F12');
    cv.circle(EX(331), EY(TY), S(21.4), '#1B2025');
    cv.arc(EX(331), EY(TY), S(21.4), S(23.2), 0, 360, withA('#8E969E', 0.4));
    const volute = [];
    for (let i = 0; i <= 28; i++) {
        const t = i / 28, a = 42 + t * 312, rr = 8 + t * 12.3;
        volute.push([331 + Math.sin(a * RAD) * rr, TY - Math.cos(a * RAD) * rr]);
    }
    cv.polyline(volute.map(function (p) { return [EX(p[0]), EY(p[1])]; }), Math.max(1.3, S(2.2)),
        withA(hot ? C.amber : '#9BA4AD', 0.42 * dormant + 0.1));
    cv.circle(EX(331), EY(TY), S(7.6), '#090C0E');
    cv.arc(EX(331), EY(TY), S(6.4), S(7.7), 0, 360, withA('#C4CCD4', 0.35));
    const tspin = active ? crank * 1.6 + now * 0.012 : 0;
    for (let i = 0; i < 7; i++) {
        const a = tspin + i * (360 / 7);
        const p1 = pt(331, TY, 4.2, a), p2 = pt(331, TY, 10.4, a + 6);
        cv.line(EX(p1[0]), EY(p1[1]), EX(p2[0]), EY(p2[1]), Math.max(0.8, S(1.1)),
            withA(hot ? C.amber : '#DDE3E9', 0.22 * dormant + 0.08));
    }
    cv.circle(EX(331), EY(TY), S(3.4), '#14181C');
    cv.circle(EX(331), EY(TY), S(1.4), '#E3E8ED');
    // compressor casing (small cold snail, up and to the right)
    cv.circle(EX(357), EY(CYc), S(14.5), '#0C0F12');
    cv.circle(EX(357), EY(CYc), S(13.4), '#1A1E23');
    cv.arc(EX(357), EY(CYc), S(10.6), S(13.4), 0, 360, withA('#7F8992', 0.5));
    cv.circle(EX(357), EY(CYc), S(5.2), '#080A0C');
    cv.arc(EX(357), EY(CYc), S(4), S(5.3), 0, 360, withA(C.blue, 0.55));
    const cspin = active ? -crank * 2.1 - now * 0.02 : 0;
    for (let i = 0; i < 6; i++) {
        const a = cspin + i * 60;
        const p1 = pt(357, CYc, 3.5, a), p2 = pt(357, CYc, 8.6, a + 12);
        cv.line(EX(p1[0]), EY(p1[1]), EX(p2[0]), EY(p2[1]), Math.max(0.8, S(1.1)), withA(C.blue, 0.25 * dormant + 0.1));
    }
    cv.circle(EX(357), EY(CYc), S(2.0), '#DCE2E8');
    // centre cartridge / oil feed
    cv.line(EX(337), EY(TY - 6), EX(352), EY(CYc + 4), Math.max(2, S(5)), '#111519');
    cv.circle(EX(344), EY(TY - 10), S(3.8), '#1D2228');
    cv.arc(EX(344), EY(TY - 10), S(2.9), S(3.9), 0, 360, withA('#FFFFFF', 0.2));
    cv.line(EX(331), EY(130), EX(331), EY(TY - 13), Math.max(1, S(1.2)), withA(C.amber, hot ? 0.65 : 0.3));
    cv.circle(EX(331), EY(130), S(2.2), withA(C.amber, 0.7));
    // wastegate actuator
    cv.circle(EX(303), EY(TY - 7), S(6.2), '#111519');
    cv.arc(EX(303), EY(TY - 7), S(4.6), S(6.1), 0, 360, withA('#7F8992', 0.5));
    cv.line(EX(309), EY(TY - 4), EX(321), EY(TY - 1), Math.max(1, S(1.4)), '#3A4047');

    // charge pipe: compressor -> intake plenum, running pulse visible
    const cpipe = [[355, 128], [371, 117], [381, 100], [381, 70], [368, 47], [336, 30]];
    cv.polyline(cpipe.map(function (p) { return [EX(p[0]), EY(p[1])]; }), Math.max(6, S(10.5)), '#081015');
    cv.polyline(cpipe.map(function (p) { return [EX(p[0]), EY(p[1])]; }), Math.max(4, S(7)), '#272C32');
    cv.polyline(cpipe.map(function (p) { return [EX(p[0]), EY(p[1])]; }), Math.max(1, S(1.5)), withA(C.blue, 0.45));
    [[355, 128], [336, 30]].forEach(function (p) {
        cv.circle(EX(p[0]), EY(p[1]), S(4.6), '#101317');
        cv.arc(EX(p[0]), EY(p[1]), S(3.6), S(4.8), 0, 360, withA('#9AA2AA', 0.7));
    });
    // blow-off valve
    cv.circle(EX(381), EY(86), S(4.2), '#1D2227');
    cv.arc(EX(381), EY(86), S(3), S(4.2), 0, 360, withA(C.blue, 0.5));
    if (active) {
        for (let i = 0; i < 3; i++) {
            const t = mod((now * 0.00045 * (0.4 + Math.min(rpmRaw, 12000) / 9000)) + i / 3, 1);
            const k = t * (cpipe.length - 1), i0 = Math.floor(k), f = k - i0;
            const a = cpipe[i0], b = cpipe[Math.min(cpipe.length - 1, i0 + 1)];
            const px = a[0] + (b[0] - a[0]) * f, py = a[1] + (b[1] - a[1]) * f;
            cv.circle(EX(px), EY(py), S(2.1), withA(C.blue, 0.95));
            cv.circle(EX(px), EY(py), S(3.5), withA(C.blue, 0.13));
        }
    }
    // heat glow right around the turbine, after the metal
    if (hot && active) {
        for (let i = 0; i < 3; i++) {
            cv.arc(EX(331), EY(TY), S(23 + i * 4), S(25 + i * 4), -120, 120, withA(heat, 0.16 - i * 0.04));
        }
    } else if (cold && active) {
        cv.arc(EX(357), EY(CYc), S(14), S(16.5), 0, 360, withA(C.cold, 0.25));
    }

    /* ---------- tiny redline-tinted heat strips on the block ---------- */
    if (hot) {
        cv.line(EX(78), EY(127), EX(328), EY(127), Math.max(1, S(1.4)), withA(heat, 0.4));
        cv.line(EX(78), EY(61), EX(94), EY(61), Math.max(1, S(1.4)), withA(heat, 0.28));
    }
    // dormant: sink the whole illustration into the dark bay, without hiding its shape
    if (!active) {
        cv.roundRect(X(BAY.x + 1), Y(BAY.y + 1), S(BAY.w - 2), S(BAY.h - 2), S(9), withA('#000000', 0.4));
    }

    /* ---------- rpm sweep ---------- */
    const G = GAUGE;
    const aAt = function (frac) { return G.a0 + (G.a1 - G.a0) * clamp(frac, 0, 1); };
    const fRed = clamp((redline - 0) / scaleMax, 0, 1);
    const fVal = rpmRaw === null ? 0 : clamp(rpmRaw / scaleMax, 0, 1);
    // track
    cv.arc(X(G.cx), Y(G.cy), S(G.r0), S(G.r1), G.a0, G.a1, C.track, { round: true });
    // redline zone
    cv.arc(X(G.cx), Y(G.cy), S(G.r0), S(G.r1), aAt(fRed), G.a1, withA(C.red, 0.26));
    // ticks
    const nTicks = Math.round(scaleMax / 500);
    for (let i = 0; i <= nTicks; i++) {
        const f = i / nTicks, a = aAt(f), major = i % 2 === 0;
        const ri = G.r1 + 3, ro = G.r1 + (major ? 8 : 5.3);
        const p1 = pt(G.cx, G.cy, ri, a), p2 = pt(G.cx, G.cy, ro, a);
        cv.line(X(p1[0]), Y(p1[1]), X(p2[0]), Y(p2[1]), Math.max(0.8, S(major ? 1.6 : 1.1)),
            withA(f >= fRed ? C.red : C.tick, major ? 0.9 : 0.55));
    }
    // redline mark
    const ar = aAt(fRed);
    const r1 = pt(G.cx, G.cy, G.r0 - 2, ar), r2 = pt(G.cx, G.cy, G.r1 + 10, ar);
    cv.line(X(r1[0]), Y(r1[1]), X(r2[0]), Y(r2[1]), Math.max(1, S(1.4)), withA(C.red, 0.95));
    // white OEM sweep; the data tip carries the M blue accent
    if (fVal > 0.002) {
        const av = aAt(fVal);
        cv.arc(X(G.cx), Y(G.cy), S(G.r0 - 1), S(G.r1 + 1), G.a0, av, withA(C.text, 0.06), { round: true });
        cv.arc(X(G.cx), Y(G.cy), S(G.r0), S(G.r1), G.a0, av, C.text, { round: true });
        cv.arc(X(G.cx), Y(G.cy), S(G.r0 + 1.2), S(G.r0 + 2.2), G.a0, av, withA(accent, 0.6));
        const tip = pt(G.cx, G.cy, (G.r0 + G.r1) / 2, av);
        cv.circle(X(tip[0]), Y(tip[1]), S(4.4), withA(accent, 0.2));
        cv.circle(X(tip[0]), Y(tip[1]), S(2.3), accent);
    }
    // rpm number and captions
    T(cv, 'ОБОРОТЫ', X(G.cx), Y(G.cy - 19), S(8.2), accent, 'bold', 'center', S(1.2));
    const rpmStr = rpmRaw === null ? '—' : String(Math.round(rpmRaw));
    let rpmSize = rpmRaw === null ? 27 : 30;
    if (rpmRaw === null) {
        T(cv, rpmStr, X(G.cx), Y(G.cy + 10), S(rpmSize), C.dim, 'label', 'center', 0);
    } else {
        let rw = wOf(cv, rpmStr, S(rpmSize), 'num', 0);
        if (rw > S(76)) rpmSize *= S(76) / rw;
        N(cv, rpmStr, X(G.cx), Y(G.cy + 10), S(rpmSize), active ? C.text : C.dim, 'center');
    }
    T(cv, 'об/мин', X(G.cx), Y(G.cy + 30), S(9.6), C.dim, 'label', 'center', S(0.15));

    /* ---------- temperature chips ---------- */
    cv.line(X(434), Y(134), X(586), Y(134), Math.max(0.7, S(1)), withA(C.panelEdge, 0.6));
    T(cv, 'ТЕМПЕРАТУРА', X(TEMP_BOX.x), Y(150), S(8.8), C.dim, 'bold', 'left', S(1.1));
    const tRows = [
        { label: 'ОЖ', value: ts.coolant, kind: 'coolant', y: 170, min: 40, max: 130, warn: 105, crit: 114 },
        { label: 'Масло', value: ts.oil, kind: 'oil', y: 193, min: 40, max: 150, warn: 116, crit: 130 },
    ];
    tRows.forEach(function (row) {
        const col = tempColor(row.value, row.kind);
        T(cv, row.label, X(TEMP_BOX.x), Y(row.y), S(10.5), C.text, 'label', 'left', S(0.15));
        const known = isNum(row.value);
        const valStr = known ? String(Math.round(row.value)) : '—';
        const vs = 13.2;
        const unit = ' °C';
        const vw = wOf(cv, valStr, S(vs), known ? 'num' : 'label', 0);
        const uw = wOf(cv, unit, S(vs - 2.8), 'label', 0);
        const vx = X(TEMP_BOX.x + TEMP_BOX.w) - uw - vw;
        if (known) N(cv, valStr, vx, Y(row.y), S(vs), col, 'left');
        else T(cv, valStr, vx, Y(row.y), S(vs), C.dim, 'label', 'left', 0);
        T(cv, unit, vx + vw, Y(row.y), S(vs - 2.8), C.dim, 'label', 'left', 0);
        const barY = row.y + 4.5, barW = TEMP_BOX.w;
        const fill = isNum(row.value) ? clamp((row.value - row.min) / (row.max - row.min), 0, 1) : 0;
        cv.roundRect(X(TEMP_BOX.x), Y(barY), S(barW), S(3.2), S(1.6), withA(C.track, 0.95));
        const warnX = clamp((row.warn - row.min) / (row.max - row.min), 0, 1);
        const critX = clamp((row.crit - row.min) / (row.max - row.min), 0, 1);
        cv.fillRect(X(TEMP_BOX.x + barW * warnX), Y(barY - 1), Math.max(1, S(1)), S(5.2), withA(C.amber, 0.55));
        cv.fillRect(X(TEMP_BOX.x + barW * critX), Y(barY - 1), Math.max(1, S(1)), S(5.2), withA(C.red, 0.65));
        if (fill > 0.01) {
            cv.roundRect(X(TEMP_BOX.x), Y(barY), S(barW * fill), S(3.2), S(1.6), col);
            cv.fillRect(X(TEMP_BOX.x + barW * fill - 1), Y(barY - 1), Math.max(1, S(1.6)), S(5.2), withA(C.text, 0.8));
        }
    });

    /* ---------- footer: engine character + torque/power ---------- */
    cv.line(X(14), Y(FOOT.line), X(586), Y(FOOT.line), Math.max(0.7, S(1)), withA(C.panelEdge, 0.55));
    T(cv, 'МОТОРНЫЙ ОТСЕК', X(16), Y(FOOT.base), S(10), C.dim, 'bold', 'left', S(0.9));
    // right: torque · power, numbers in the numeric atlas, units in the Cyrillic atlas
    const hasTq = isNum(data.torque), hasPw = isNum(data.power);
    const parts = [
        { s: hasTq ? String(Math.round(data.torque)) : '—', font: hasTq ? 'num' : 'label', color: hasTq ? C.amber : C.dim, size: 11 },
        { s: ' Н·м', font: 'label', color: C.dim, size: 9.2 },
        { s: '   ·   ', font: 'label', color: C.dim, size: 9.2 },
        { s: hasPw ? String(Math.round(data.power)) : '—', font: hasPw ? 'num' : 'label', color: hasPw ? C.blue : C.dim, size: 11 },
        { s: ' кВт', font: 'label', color: C.dim, size: 9.2 },
    ];
    let total = 0;
    parts.forEach(function (p) { total += wOf(cv, p.s, S(p.size), p.font, 0); });
    let px = X(586) - total;
    parts.forEach(function (p) {
        T(cv, p.s, px, Y(FOOT.base), S(p.size), p.color, p.font, 'left', 0);
        px += wOf(cv, p.s, S(p.size), p.font, 0);
    });

    return {
        layout: L, rpm: rpmRaw, active: active, temp: ts.key, tempColor: heat,
        redline: redline, scaleMax: scaleMax, status: statusText,
    };
}

module.exports = { drawEngine: drawEngine, engineLayout: engineLayout, ENGINE_COLORS: ENGINE_COLORS };