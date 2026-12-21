'use strict';
/**
 * car_view.js - Pulse Diagnostics' tyre card for BMW MGU.
 *
 * BMW M Cockpit styled top view of a sports sedan: glossy dark graphite paint
 * with crisp white/grey contour lines, dark glass, M tricolour details and red /
 * blue brake calipers. Each wheel has a pressure / temperature callout linked
 * by a fine leader line and colour-coded against its target pressure.
 *
 * Self-contained: no require('./kit/...'), no optional chaining, nullish
 * coalescing, object spread or syntax Node 8 can't parse. Only Canvas commands.
 *
 * drawCarTyres(cv, x, y, w, h, data, opts)
 *   data = { pFL, pFR, pRL, pRR (bar), ptFL.. (target bar, optional),
 *            tFL.. (°C, optional) }       -- any value may be null / missing
 *   opts = { press(v)->display, pressU:'бар'|'psi',
 *            temp(v)->display,  tempU:'°C'|'°F', decimals:1, now }
 *
 * All visible labels are Russian and drawn literally (i18n never rewrites them).
 * The drawing scales uniformly from the 729 x 172 design box and is centred in
 * the given rectangle, so nothing clips in slightly different card sizes.
 */

/* M Cockpit palette */
const M_ICE = '#7FB8FF';     // light M blue
const M_BLUE = '#2E6DE0';    // deep M blue
const M_RED = '#E7222E';     // M red
const AMBER = '#FFB020';     // warning
const WHITE = '#F5F7FA';
const DIM = '#8A96A3';

/* glossy graphite body / glass / trim */
const BODY = '#171C21';
const BODY_HI = '#222A31';
const CARBON = '#141A20';
const GLASS = '#08131B';
const GLASS_HI = '#1B3445';
const TRIM = '#3C4750';
const TRIM_HI = '#BCC7CF';
const CHROME = '#D8E0E5';
const TYRE = '#050709';
const TYRE_HI = '#151B20';
const RIM = '#78868F';
const RIM_HI = '#B7C2C9';

const DESIGN_W = 729;
const DESIGN_H = 172;
const CAR_X = 216;
const CAR_L = 298;
const CAR_CY = 87;
const CAR_W2 = 56.5;

/* ---------- tiny colour helpers (standalone, same shapes as kit/canvas) ---------- */
function rgbaOf(c) {
    if (Array.isArray(c)) return c.length === 4 ? c : [c[0] || 0, c[1] || 0, c[2] || 0, 255];
    let s = String(c).replace('#', '');
    if (s.length === 3) s = s.charAt(0) + s.charAt(0) + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2);
    return [parseInt(s.slice(0, 2), 16) || 0, parseInt(s.slice(2, 4), 16) || 0,
        parseInt(s.slice(4, 6), 16) || 0, s.length >= 8 ? parseInt(s.slice(6, 8), 16) || 0 : 255];
}
function withAlpha(c, a) {
    const v = rgbaOf(c);
    return [v[0], v[1], v[2], Math.round(Math.max(0, Math.min(1, a)) * 255)];
}

/* ---------- numeric helpers ---------- */
function isNum(v) { return typeof v === 'number' && isFinite(v); }
function toNum(v) {
    if (isNum(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v);
    return null;
}
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }

/** Catmull-Rom sampling over [[t, value], ...] keys. */
function smoothKeys(keys, steps) {
    const out = [], n = keys.length;
    for (let i = 0; i < n - 1; i++) {
        const p0 = keys[i === 0 ? 0 : i - 1], p1 = keys[i], p2 = keys[i + 1], p3 = keys[i + 2 < n ? i + 2 : n - 1];
        for (let s = 0; s < steps; s++) {
            const t = s / steps, t2 = t * t, t3 = t2 * t;
            const v = 0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t +
                (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
                (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
            out.push([lerp(p1[0], p2[0], t), Math.max(0.02, v)]);
        }
    }
    out.push([keys[n - 1][0], keys[n - 1][1]]);
    return out;
}

/* ---------- body width profile: fraction of half-width along the car ---------- */
const PROFILE_KEYS = [
    [0.000, 0.540], [0.004, 0.640], [0.012, 0.770], [0.028, 0.880],
    [0.055, 0.948], [0.090, 0.982], [0.140, 0.995], [0.190, 0.982],
    [0.235, 0.998], [0.275, 0.958], [0.330, 0.930], [0.400, 0.926],
    [0.480, 0.934], [0.550, 0.940], [0.620, 0.960], [0.680, 0.986],
    [0.735, 0.998], [0.785, 1.000], [0.820, 0.990], [0.855, 0.968],
    [0.895, 0.930], [0.930, 0.872], [0.958, 0.792], [0.982, 0.700],
    [1.000, 0.550],
];
const PROFILE = smoothKeys(PROFILE_KEYS, 4);

function halfWidthAt(t) {
    t = clamp(t, 0, 1);
    for (let i = 1; i < PROFILE.length; i++) {
        if (t <= PROFILE[i][0]) {
            const a = PROFILE[i - 1], b = PROFILE[i];
            const f = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
            return lerp(a[1], b[1], f) * CAR_W2;
        }
    }
    return PROFILE[PROFILE.length - 1][1] * CAR_W2;
}

function formatValue(v, fn, decimals) {
    if (v === null || v === undefined) return null;
    const n = toNum(v);
    if (n === null) return null;
    let out = typeof fn === 'function' ? fn(n) : n;
    if (isNum(out)) return out.toFixed(decimals == null ? 1 : decimals);
    if (out === null || out === undefined || out === '') return null;
    return String(out);
}
function formatTemp(v, fn) {
    if (v === null || v === undefined) return null;
    const n = toNum(v);
    if (n === null) return null;
    let out = typeof fn === 'function' ? fn(n) : n;
    if (isNum(out)) return String(Math.round(out));
    if (out === null || out === undefined || out === '') return null;
    return String(out);
}

/** Pressure status against target (bar), in M Cockpit colours. */
function statusFor(p, target) {
    if (p === null) return DIM;
    if (target !== null && target > 0) {
        const rel = Math.abs(p - target) / target;
        if (rel <= 0.05) return M_ICE;
        if (rel <= 0.12) return AMBER;
        return M_RED;
    }
    if (p >= 1.9 && p <= 3.0) return M_ICE;
    if (p >= 1.65 && p <= 3.35) return AMBER;
    return M_RED;
}

/**
 * Draw the tyre card. See the header for data / opts. Returns nothing.
 */
function drawCarTyres(cv, x, y, w, h, data, opts) {
    if (!cv || !(w > 0) || !(h > 0)) return;
    data = data || {};
    opts = opts || {};

    const S = Math.min(w / DESIGN_W, h / DESIGN_H);
    if (!(S > 0)) return;
    const OX = x + (w - DESIGN_W * S) / 2;
    const OY = y + (h - DESIGN_H * S) / 2;

    function X(v) { return OX + v * S; }
    function Y(v) { return OY + v * S; }
    function FS(v) { return v * S; }
    function pt(u, v) { return [CAR_X + u * CAR_L, CAR_CY + v]; }
    function map(pts) {
        const out = [];
        for (let i = 0; i < pts.length; i++) out.push([X(pts[i][0]), Y(pts[i][1])]);
        return out;
    }
    function fillPts(pts, c) { cv.fill(map(pts), c); }
    function linePts(a, b, width, c) { cv.line(X(a[0]), Y(a[1]), X(b[0]), Y(b[1]), FS(width), c); }
    function circlePts(cx, cy, r, c) { cv.circle(X(cx), Y(cy), FS(r), c); }
    function arcPts(cx, cy, r0, r1, a0, a1, c, o) { cv.arc(X(cx), Y(cy), FS(r0), FS(r1), a0, a1, c, o); }
    function polyPts(pts, width, c) { cv.polyline(map(pts), FS(width), c); }
    function textAt(str, px, baseline, size, color, font, align, spacing) {
        return cv.text(String(str), X(px), Y(baseline), FS(size), color, {
            font: font || 'label', align: align || 'left',
            spacing: FS(spacing == null ? 0 : spacing), literal: true,
        });
    }
    function measure(str, size, font, spacing) {
        return cv.textWidth(String(str), FS(size), {
            font: font || 'label', spacing: FS(spacing == null ? 0 : spacing), literal: true,
        });
    }
    function fitSize(str, size, maxWidth, font, spacing, minSize) {
        let s = size;
        while (s > minSize && measure(str, s, font, spacing) > maxWidth) s -= 0.5;
        return s;
    }
    function mBars(cx, cy, scale, vertical) {
        const cols = [M_ICE, M_BLUE, M_RED];
        for (let i = 0; i < 3; i++) {
            if (vertical) {
                fillPts([[cx + i * 2.2 * scale, cy - 2.6 * scale], [cx + (i * 2.2 + 1.35) * scale, cy - 2.6 * scale],
                    [cx + (i * 2.2 + 1.35) * scale, cy + 2.6 * scale], [cx + i * 2.2 * scale, cy + 2.6 * scale]], cols[i]);
            } else {
                fillPts([[cx + i * 2.3 * scale, cy - 2.8 * scale], [cx + (i * 2.3 + 1.2) * scale, cy - 2.8 * scale],
                    [cx + (i * 2.3 - 0.7) * scale, cy + 2.8 * scale], [cx + (i * 2.3 - 1.7) * scale, cy + 2.8 * scale]], cols[i]);
            }
        }
    }

    const pressU = opts.pressU == null ? 'бар' : String(opts.pressU);
    const tempU = opts.tempU == null ? '°C' : String(opts.tempU);
    const decimals = opts.decimals == null ? 1 : opts.decimals;
    const pressFn = typeof opts.press === 'function' ? opts.press : null;
    const tempFn = typeof opts.temp === 'function' ? opts.temp : null;

    const tyres = {
        FL: { p: toNum(data.pFL), pt: toNum(data.ptFL), t: toNum(data.tFL) },
        FR: { p: toNum(data.pFR), pt: toNum(data.ptFR), t: toNum(data.tFR) },
        RL: { p: toNum(data.pRL), pt: toNum(data.ptRL), t: toNum(data.tRL) },
        RR: { p: toNum(data.pRR), pt: toNum(data.ptRR), t: toNum(data.tRR) },
    };
    Object.keys(tyres).forEach(function (k) {
        const t = tyres[k];
        t.value = formatValue(t.p, pressFn, decimals);
        t.target = formatValue(t.pt, pressFn, decimals);
        t.temp = formatTemp(t.t, tempFn);
        t.color = statusFor(t.p, t.pt);
    });

    /* ---------- layout ---------- */
    const wheelV = 51.6, wheelR = 16.1;
    const wheelXFront = CAR_X + CAR_L * 0.235;
    const wheelXRear = CAR_X + CAR_L * 0.815;
    const rowTop = 24, rowBottom = 100;
    const leftEdge = 177, rightEdge = 551;
    const callouts = [
        { key: 'FR', side: 'left', top: rowTop, header: 'ПЕРЕД · ПРАВО', wx: wheelXFront, wy: CAR_CY - wheelV, ang: 315 },
        { key: 'FL', side: 'left', top: rowBottom, header: 'ПЕРЕД · ЛЕВО', wx: wheelXFront, wy: CAR_CY + wheelV, ang: 225 },
        { key: 'RR', side: 'right', top: rowTop, header: 'ЗАД · ПРАВО', wx: wheelXRear, wy: CAR_CY - wheelV, ang: 45 },
        { key: 'RL', side: 'right', top: rowBottom, header: 'ЗАД · ЛЕВО', wx: wheelXRear, wy: CAR_CY + wheelV, ang: 135 },
    ];
    callouts.forEach(function (c) {
        c.valBaseline = c.top + 42;
        c.color = tyres[c.key].color;
        c.leaderEnd = [c.wx + Math.sin(c.ang * Math.PI / 180) * (wheelR + 0.8),
            c.wy - Math.cos(c.ang * Math.PI / 180) * (wheelR + 0.8)];
    });

    /* ---------- leader lines under the car ---------- */
    callouts.forEach(function (c) {
        const sx = c.side === 'left' ? 184 : 545;
        const sy = c.valBaseline - 7;
        const ex = c.leaderEnd[0], ey = c.leaderEnd[1];
        const kx = sx + (c.side === 'left' ? 12 : -12);
        cv.polyline([[X(sx), Y(sy)], [X(kx), Y(sy)], [X(ex), Y(ey)]], FS(0.9),
            withAlpha(c.color, c.color === DIM ? 0.18 : 0.42));
    });

    /* ---------- floor shadow ---------- */
    const outline = buildOutline();
    const shadowA = [], shadowB = [];
    for (let i = 0; i < outline.length; i++) {
        const p = outline[i];
        shadowA.push([X(p[0] + 0.5 + (p[0] - CAR_X - CAR_L / 2) * 0.012), Y(p[1] + (p[1] - CAR_CY) * 0.02 + 3.0)]);
        shadowB.push([X(p[0] + (p[0] - CAR_X - CAR_L / 2) * 0.04), Y(p[1] + (p[1] - CAR_CY) * 0.045 + 1.8)]);
    }
    cv.fill(shadowA, withAlpha('#000000', 0.26));
    cv.fill(shadowB, withAlpha('#000000', 0.14));
    linePts([126, CAR_CY + 67], [602, CAR_CY + 67], 0.8, withAlpha('#20272C', 0.55));

    /* ---------- car ---------- */
    fillPts(outline, BODY);
    drawBodyShading(outline);
    drawWheels();
    drawHood();
    drawCabin();
    drawBoot();
    drawFrontFascia();
    drawRearFascia();
    drawSideDetails();
    drawMirrors();
    drawCallouts();

    /* ================= helpers ================= */

    function buildOutline() {
        const top = [], bottom = [];
        for (let i = 0; i < PROFILE.length; i++) {
            const t = PROFILE[i][0], w = PROFILE[i][1] * CAR_W2;
            top.push(pt(t, -w));
            bottom.push(pt(t, w));
        }
        const out = top.slice();
        const tailX = CAR_X + CAR_L, wEnd = PROFILE[PROFILE.length - 1][1] * CAR_W2;
        for (let i = 1; i < 10; i++) {
            const s = i / 10;
            out.push([tailX + 2.2 * Math.sin(Math.PI * s), CAR_CY + lerp(-wEnd, wEnd, s)]);
        }
        for (let i = bottom.length - 1; i >= 0; i--) out.push(bottom[i]);
        const wStart = PROFILE[0][1] * CAR_W2;
        for (let i = 1; i < 10; i++) {
            const s = i / 10;
            out.push([CAR_X - 2.4 * Math.sin(Math.PI * s), CAR_CY + lerp(wStart, -wStart, s)]);
        }
        return out;
    }
    function band(t0, t1, f0, f1, side, bow, steps) {
        const a = [], b = [], n = steps || 14;
        for (let i = 0; i <= n; i++) {
            const s = i / n, t = lerp(t0, t1, s), w = halfWidthAt(t);
            const extra = (bow || 0) * Math.sin(Math.PI * s) * CAR_W2;
            a.push(pt(t, side * (w * f0 + extra)));
            b.push(pt(t, side * (w * f1 + extra)));
        }
        return a.concat(b.reverse());
    }
    function glassBand(t0, t1, wf0, wf1, bow, steps) {
        return curvedBand(t0, t1, wf0, wf1, (wf0 + wf1) / 2, bow, steps);
    }
    function curvedBand(t0, t1, wf0, wf1, wfMid, bow, steps) {
        const left = [], right = [], n = steps || 14;
        for (let i = 0; i <= n; i++) {
            const s = i / n, bulge = Math.sin(Math.PI * s);
            const w = lerp(wf0, wf1, s) * CAR_W2 +
                ((wfMid == null ? (wf0 + wf1) / 2 : wfMid) - (wf0 + wf1) / 2) * bulge * CAR_W2 +
                (bow || 0) * bulge * CAR_W2;
            const t = lerp(t0, t1, s);
            left.push(pt(t, -w));
            right.push(pt(t, w));
        }
        return left.concat(right.reverse());
    }

    /* ---------- sheet metal shading / white line art ---------- */
    function drawBodyShading(body) {
        // soft volume: dark lower flank, cool graphite sheen biased to the upper side
        fillPts(band(0.012, 0.996, 0.77, 1.012, 1, 0, 22), withAlpha('#030608', 0.48));
        fillPts(band(0.012, 0.996, 0.87, 1.006, -1, 0, 22), withAlpha('#A9BAC4', 0.06));
        fillPts(band(0.07, 0.94, 0.10, 0.65, -1, 0, 22), withAlpha('#7E929E', 0.075));
        fillPts(band(0.20, 0.90, 0.50, 0.73, 1, 0, 18), withAlpha('#030608', 0.18));
        fillPts(band(0.34, 0.77, 0.16, 0.53, -1, 0, 18), withAlpha('#D7E2E8', 0.028));

        // crisp outline
        polyPts(body.concat([body[0]]), 1.0, withAlpha(TRIM_HI, 0.55));
        const edgeTop = [], edgeBottom = [];
        for (let i = 0; i < PROFILE.length; i++) {
            const t = PROFILE[i][0], w = PROFILE[i][1] * CAR_W2;
            edgeTop.push(pt(t, -w));
            edgeBottom.push(pt(t, w));
        }
        polyPts(edgeTop, 1.0, withAlpha(WHITE, 0.58));
        polyPts(edgeBottom, 1.0, withAlpha('#8C979F', 0.34));

        // long shoulder line (the G20's crease) running into the light
        const shoulderTop = [], shoulderBottom = [];
        for (let i = 0; i <= 40; i++) {
            const t = lerp(0.07, 0.94, i / 40), w = halfWidthAt(t);
            shoulderTop.push(pt(t, -w * 0.85));
            shoulderBottom.push(pt(t, w * 0.85));
        }
        polyPts(shoulderTop, 0.9, withAlpha(WHITE, 0.19));
        polyPts(shoulderBottom, 0.9, withAlpha(WHITE, 0.075));
        const shShadow = [];
        for (let i = 0; i < shoulderTop.length; i++) shShadow.push([shoulderTop[i][0], shoulderTop[i][1] + 1.1]);
        polyPts(shShadow, 1.2, withAlpha('#020406', 0.42));

        // the rear haunch catches an extra highlight (M wide-body shoulder)
        const haunchTop = [], haunchBottom = [];
        for (let i = 0; i <= 22; i++) {
            const t = lerp(0.605, 0.885, i / 22), w = halfWidthAt(t);
            haunchTop.push(pt(t, -w * 0.925));
            haunchBottom.push(pt(t, w * 0.925));
        }
        polyPts(haunchTop, 0.8, withAlpha(WHITE, 0.16));
        polyPts(haunchBottom, 0.8, withAlpha(WHITE, 0.075));
        const haunchDark = [];
        for (let i = 0; i < haunchTop.length; i++) haunchDark.push([haunchTop[i][0], haunchTop[i][1] + 0.9]);
        polyPts(haunchDark, 0.9, withAlpha('#010304', 0.3));

        // front / rear bumper shut lines
        for (let s = 0; s < 2; s++) {
            const t = s ? 0.932 : 0.038, w = halfWidthAt(t), a = [];
            for (let i = 0; i <= 10; i++) a.push(pt(t, lerp(-w * 0.92, w * 0.92, i / 10)));
            polyPts(a, 0.8, withAlpha('#020406', 0.7));
        }
        // slim dark side sill with a fine white lower highlight
        fillPts(band(0.35, 0.70, 0.925, 0.996, 1, 0, 14), withAlpha('#030507', 0.44));
        fillPts(band(0.35, 0.70, 0.925, 0.996, -1, 0, 14), withAlpha('#030507', 0.30));
        const sillA = [], sillB = [];
        for (let i = 0; i <= 24; i++) {
            const t = lerp(0.36, 0.695, i / 24), w = halfWidthAt(t);
            sillA.push(pt(t, -w * 0.985));
            sillB.push(pt(t, w * 0.985));
        }
        polyPts(sillA, 0.7, withAlpha(WHITE, 0.17));
        polyPts(sillB, 0.6, withAlpha(WHITE, 0.08));
    }

    /* ---------- wheels ---------- */
    function wheel(cx, cy, side, front) {
        const r = wheelR, caliper = front ? M_RED : M_BLUE;
        // compact wheel well – no oversized black halo, just a taut arch shadow
        circlePts(cx, cy, r + 2.3, withAlpha('#000000', 0.68));
        circlePts(cx, cy, r + 1.2, '#0A0E12');
        circlePts(cx, cy, r, TYRE);
        arcPts(cx, cy, r * 0.72, r * 0.995, 0, 360, TYRE_HI);
        // longitudinal tread grooves, not chunky off-road blocks
        arcPts(cx, cy, r * 0.885, r * 0.905, 0, 360, withAlpha('#070B0E', 0.9));
        arcPts(cx, cy, r * 0.825, r * 0.835, 0, 360, withAlpha('#324049', 0.4));
        arcPts(cx, cy, r * 0.955, r * 0.965, 0, 360, withAlpha('#2A363D', 0.55));
        arcPts(cx, cy, r * 0.71, r * 0.735, 0, 360, withAlpha('#8A98A1', 0.35));
        arcPts(cx, cy, r * 0.975, r * 0.995, -55, 70, withAlpha('#9CAAB3', 0.35));
        arcPts(cx, cy, r * 0.975, r * 0.995, 125, 250, withAlpha('#9CAAB3', 0.20));
        // larger, lighter alloy face
        arcPts(cx, cy, r * 0.635, r * 0.70, 0, 360, '#6D7A83');
        circlePts(cx, cy, r * 0.635, '#0A0E12');
        circlePts(cx, cy, r * 0.585, '#3B464F');
        arcPts(cx, cy, r * 0.30, r * 0.50, 0, 360, '#1D2429');
        // brake caliper: red front axle, blue rear axle, on the exposed side of the disc
        const cal0 = side < 0 ? (front ? 35 : 315) : (front ? 145 : 225);
        arcPts(cx, cy, r * 0.31, r * 0.53, cal0 - 17, cal0 + 17, caliper, { round: true });
        arcPts(cx, cy, r * 0.35, r * 0.47, cal0 - 9, cal0 + 9, withAlpha('#FFFFFF', 0.32), { round: true });
        // ten thin silver spokes
        for (let i = 0; i < 10; i++) {
            const a = i * 36 + 9;
            const a0 = (a - 5.2) * Math.PI / 180, a1 = (a + 5.2) * Math.PI / 180;
            fillPts([
                [cx + Math.sin(a0) * r * 0.17, cy - Math.cos(a0) * r * 0.17],
                [cx + Math.sin(a1) * r * 0.17, cy - Math.cos(a1) * r * 0.17],
                [cx + Math.sin(a1) * r * 0.61, cy - Math.cos(a1) * r * 0.61],
                [cx + Math.sin(a0) * r * 0.61, cy - Math.cos(a0) * r * 0.61],
            ], i % 2 ? withAlpha(RIM, 0.82) : withAlpha(RIM_HI, 0.9));
        }
        arcPts(cx, cy, r * 0.60, r * 0.635, 0, 360, withAlpha(RIM_HI, 0.6));
        // hub with a BMW roundel-inspired centre
        circlePts(cx, cy, r * 0.16, '#C3CED5');
        circlePts(cx, cy, r * 0.12, '#0A0E12');
        arcPts(cx, cy, r * 0.045, r * 0.11, 0, 90, withAlpha(M_ICE, 0.95));
        arcPts(cx, cy, r * 0.045, r * 0.11, 180, 270, withAlpha(M_ICE, 0.95));
        arcPts(cx, cy, r * 0.045, r * 0.11, 90, 180, withAlpha('#FFFFFF', 0.9));
        arcPts(cx, cy, r * 0.045, r * 0.11, 270, 360, withAlpha('#FFFFFF', 0.9));
        circlePts(cx, cy, r * 0.035, '#E2E9ED');
        // white arch lip over the exposed half of the wheel
        if (side < 0) arcPts(cx, cy, r + 1.4, r + 2.2, -82, 82, withAlpha('#E6EDF2', 0.58));
        else arcPts(cx, cy, r + 1.4, r + 2.2, 98, 262, withAlpha('#E6EDF2', 0.52));
    }
    function drawWheels() {
        const spots = [
            [wheelXFront, CAR_CY - wheelV, -1, true],
            [wheelXFront, CAR_CY + wheelV, 1, true],
            [wheelXRear, CAR_CY - wheelV, -1, false],
            [wheelXRear, CAR_CY + wheelV, 1, false],
        ];
        for (let i = 0; i < spots.length; i++) {
            const cx = spots[i][0], cy = spots[i][1], side = spots[i][2];
            wheel(cx, cy, side, spots[i][3]);
            coverInnerCap(cx, cy, side);
        }
    }

    /** The fender overlaps only the inner third of each wheel, so the alloy stays visible. */
    function coverInnerCap(cx, cy, side) {
        const R = wheelR + 2.2;
        const chord = 0.30 * wheelR;
        const c = chord / R;
        const a = Math.acos(Math.min(0.99, Math.max(-0.99, -c))) * 180 / Math.PI;
        const start = side < 0 ? a : -a;
        const end = side < 0 ? 360 - a : a;
        const pts = [];
        for (let i = 0; i <= 20; i++) {
            const ang = (start + (end - start) * i / 20) * Math.PI / 180;
            pts.push([cx + Math.sin(ang) * R, cy - Math.cos(ang) * R]);
        }
        fillPts(pts, BODY);
        const y0 = cy - side * chord;
        const xx = Math.sqrt(Math.max(0, R * R - chord * chord));
        linePts([cx - xx, y0], [cx + xx, y0], 0.55, withAlpha('#E0E7EC', 0.20));
        // a soft shadow along the fender edge where it meets the tyre
        linePts([cx - xx * 0.94, y0 + side * 0.4], [cx + xx * 0.94, y0 + side * 0.4], 0.8, withAlpha('#000000', 0.3));
    }

    /* ---------- bonnet ---------- */
    function drawHood() {
        fillPts(glassBand(0.052, 0.292, 0.555, 0.735, 0.015, 16), BODY_HI);
        fillPts(glassBand(0.058, 0.286, 0.40, 0.56, 0.008, 16), withAlpha('#A8B8C1', 0.065));
        // power dome creases
        const lines = [
            [0.29, 0.20], [-0.29, -0.20], [0.40, 0.12], [-0.40, -0.12],
        ];
        for (let l = 0; l < lines.length; l += 2) {
            const a = [], b = [];
            for (let i = 0; i <= 18; i++) {
                const t = lerp(0.075, 0.283, i / 18);
                a.push(pt(t, lines[l][0] * CAR_W2));
                b.push(pt(t, lines[l + 1][0] * CAR_W2));
            }
            polyPts(a, 0.9, withAlpha(WHITE, 0.18));
            polyPts(b, 0.8, withAlpha('#000000', 0.34));
        }
        // cowl shut line and the bonnet/fender seams
        const cowl = [];
        for (let i = 0; i <= 12; i++) {
            const s = i / 12, w = halfWidthAt(0.294);
            cowl.push(pt(0.294, lerp(-w * 0.765, w * 0.765, s)));
        }
        polyPts(cowl, 0.8, withAlpha('#020406', 0.65));
        for (let sd = -1; sd <= 1; sd += 2) {
            const seam = [], glow = [];
            for (let i = 0; i <= 18; i++) {
                const t = lerp(0.055, 0.291, i / 18), w = halfWidthAt(t);
                seam.push(pt(t, sd * w * 0.785));
                glow.push(pt(t + 0.0012, sd * w * 0.785));
            }
            polyPts(seam, 0.65, withAlpha('#020406', 0.55));
            polyPts(glow, 0.3, withAlpha(WHITE, 0.18));
        }
        linePts([CAR_X + CAR_L * 0.075, CAR_CY - 0.03 * CAR_W2], [CAR_X + CAR_L * 0.14, CAR_CY - 0.10 * CAR_W2],
            0.6, withAlpha(WHITE, 0.25));
        roundel(CAR_X + CAR_L * 0.072, CAR_CY, 4.3);
    }

    /* ---------- greenhouse / glass / roof ---------- */
    function drawCabin() {
        fillPts(glassBand(0.287, 0.700, 0.735, 0.700, 0.008, 16), withAlpha('#05090D', 0.7));

        // windshield: raked, curved, framed by visible A-pillars
        const windshield = glassBand(0.292, 0.374, 0.735, 0.605, 0.012, 16);
        fillPts(windshield, GLASS);
        fillPts(glassBand(0.298, 0.350, 0.70, 0.615, 0.008, 12), withAlpha(GLASS_HI, 0.55));
        fillPts(glassBand(0.302, 0.363, 0.64, 0.56, 0.004, 12), withAlpha(M_ICE, 0.055));
        fillPts([pt(0.302, -0.60 * CAR_W2), pt(0.327, -0.66 * CAR_W2),
            pt(0.338, -0.46 * CAR_W2), pt(0.315, -0.41 * CAR_W2)], withAlpha('#DCEBFF', 0.075));
        fillPts([pt(0.337, -0.30 * CAR_W2), pt(0.358, -0.36 * CAR_W2),
            pt(0.365, -0.12 * CAR_W2), pt(0.343, -0.10 * CAR_W2)], withAlpha('#DCEBFF', 0.05));
        polyPts(windshield.concat([windshield[0]]), 0.9, withAlpha(TRIM_HI, 0.7));
        // wipers parked under the cowl
        linePts([CAR_X + CAR_L * 0.305, CAR_CY + 3.0], [CAR_X + CAR_L * 0.325, CAR_CY + 22.0],
            0.9, withAlpha('#020406', 0.85));
        linePts([CAR_X + CAR_L * 0.315, CAR_CY - 2.8], [CAR_X + CAR_L * 0.335, CAR_CY - 21.5],
            0.9, withAlpha('#020406', 0.7));
        linePts([CAR_X + CAR_L * 0.305, CAR_CY + 2.2], [CAR_X + CAR_L * 0.325, CAR_CY + 21.0],
            0.35, withAlpha('#D6E2E9', 0.30));

        // side glass slivers under the roof, with a B-pillar
        fillPts(band(0.374, 0.610, 0.600, 0.675, -1, 0.018, 18), withAlpha(GLASS, 0.96));
        fillPts(band(0.374, 0.610, 0.600, 0.675, 1, 0.018, 18), withAlpha(GLASS, 0.96));
        const sgTop = [], sgBot = [];
        for (let i = 0; i <= 18; i++) {
            const s = i / 18, t = lerp(0.374, 0.610, s), w = halfWidthAt(t);
            sgTop.push(pt(t, -w * 0.675 - 0.018 * Math.sin(Math.PI * s) * CAR_W2));
            sgBot.push(pt(t, w * 0.675 + 0.018 * Math.sin(Math.PI * s) * CAR_W2));
        }
        polyPts(sgTop, 0.8, withAlpha(CHROME, 0.5));
        polyPts(sgBot, 0.8, withAlpha(CHROME, 0.34));
        // Hofmeister kink at the trailing edge of the side glass
        for (let s = -1; s <= 1; s += 2) {
            linePts([CAR_X + CAR_L * 0.604, CAR_CY + s * 0.675 * CAR_W2],
                [CAR_X + CAR_L * 0.617, CAR_CY + s * 0.628 * CAR_W2], 0.8, withAlpha(CHROME, 0.52));
        }
        // B-pillar
        for (let s = -1; s <= 1; s += 2) {
            linePts([CAR_X + CAR_L * 0.489, CAR_CY + s * 29.0],
                [CAR_X + CAR_L * 0.493, CAR_CY + s * 36.0], 1.1, withAlpha('#0D1216', 0.9));
            linePts([CAR_X + CAR_L * 0.489, CAR_CY + s * 29.0],
                [CAR_X + CAR_L * 0.493, CAR_CY + s * 36.0], 0.35, withAlpha(WHITE, 0.25));
        }

        // glossy carbon roof, gently wider at the B-pillar
        const roof = curvedBand(0.374, 0.610, 0.585, 0.602, 0.618, 0.002, 18);
        fillPts(roof, CARBON);
        fillPts(curvedBand(0.388, 0.570, 0.33, 0.38, 0.365, 0.0, 12), withAlpha('#5A6C79', 0.22));
        fillPts(band(0.378, 0.606, 0.57, 0.605, -1, 0.012, 14), withAlpha('#D8E2E8', 0.075));
        polyPts(roof.concat([roof[0]]), 1.0, withAlpha('#8A9BA5', 0.66));
        const railA = [], railB = [];
        for (let i = 0; i <= 16; i++) {
            const s = i / 16, t = lerp(0.380, 0.606, s), w = halfWidthAt(t);
            const wp = w * lerp(0.585, 0.602, s) + w * (0.618 - (0.585 + 0.602) / 2) * Math.sin(Math.PI * s);
            railA.push(pt(t, -wp));
            railB.push(pt(t, wp));
        }
        polyPts(railA, 0.9, withAlpha(WHITE, 0.34));
        polyPts(railB, 0.9, withAlpha(WHITE, 0.18));

        // A-pillars and C-pillars in body colour, with a fine white edge
        for (let s = -1; s <= 1; s += 2) {
            const aPillar = [pt(0.288, s * 0.73 * CAR_W2), pt(0.295, s * 0.755 * CAR_W2),
                pt(0.378, s * 0.625 * CAR_W2), pt(0.370, s * 0.600 * CAR_W2)];
            fillPts(aPillar, BODY_HI);
            polyPts(aPillar.concat([aPillar[0]]), 0.55, withAlpha(WHITE, 0.30));
            const cPillar = [pt(0.605, s * 0.585 * CAR_W2), pt(0.611, s * 0.635 * CAR_W2),
                pt(0.695, s * 0.700 * CAR_W2), pt(0.700, s * 0.665 * CAR_W2)];
            fillPts(cPillar, BODY_HI);
            polyPts(cPillar.concat([cPillar[0]]), 0.55, withAlpha(WHITE, 0.24));
        }

        // sunroof
        const srT0 = 0.418, srT1 = 0.548;
        cv.roundRect(X(CAR_X + CAR_L * srT0), Y(CAR_CY - 0.38 * CAR_W2),
            FS(CAR_L * (srT1 - srT0)), FS(0.76 * CAR_W2), FS(2.4), withAlpha('#09141B', 0.98));
        cv.strokeRoundRect(X(CAR_X + CAR_L * srT0), Y(CAR_CY - 0.38 * CAR_W2),
            FS(CAR_L * (srT1 - srT0)), FS(0.76 * CAR_W2), FS(2.4), FS(0.7), withAlpha('#8A9AA5', 0.55));
        linePts([CAR_X + CAR_L * 0.432, CAR_CY - 0.25 * CAR_W2], [CAR_X + CAR_L * 0.432, CAR_CY + 0.21 * CAR_W2],
            0.6, withAlpha(M_ICE, 0.20));
        // shark-fin aerial
        fillPts([[CAR_X + CAR_L * 0.573, CAR_CY - 1.2], [CAR_X + CAR_L * 0.590, CAR_CY - 0.4],
            [CAR_X + CAR_L * 0.579, CAR_CY + 1.6], [CAR_X + CAR_L * 0.565, CAR_CY + 0.9]], withAlpha('#05080B', 0.94));

        // rear glass
        const rearGlass = glassBand(0.610, 0.694, 0.600, 0.665, -0.008, 16);
        fillPts(rearGlass, GLASS);
        fillPts(glassBand(0.624, 0.681, 0.57, 0.62, -0.003, 12), withAlpha(GLASS_HI, 0.42));
        fillPts(glassBand(0.628, 0.663, 0.29, 0.41, 0, 12), withAlpha(M_ICE, 0.06));
        polyPts(rearGlass.concat([rearGlass[0]]), 0.9, withAlpha(TRIM_HI, 0.66));
        // high-mounted brake light
        linePts([CAR_X + CAR_L * 0.671, CAR_CY - 0.42 * CAR_W2], [CAR_X + CAR_L * 0.692, CAR_CY],
            0.9, withAlpha(M_RED, 0.9));
        linePts([CAR_X + CAR_L * 0.692, CAR_CY], [CAR_X + CAR_L * 0.671, CAR_CY + 0.42 * CAR_W2],
            0.9, withAlpha(M_RED, 0.65));

        // door cuts
        for (let s = -1; s <= 1; s += 2) {
            for (let j = 0; j < 2; j++) {
                const t = j === 0 ? 0.453 : 0.577;
                const a = [], w = halfWidthAt(t);
                for (let i = 0; i <= 8; i++) {
                    const f = lerp(0.67, 0.972, i / 8);
                    a.push(pt(t + Math.sin(i / 8 * Math.PI) * 0.006, s * w * f));
                }
                polyPts(a, 0.8, withAlpha('#010304', 0.7));
                const hi = [];
                for (let i = 0; i <= 8; i++) {
                    const f = lerp(0.67, 0.972, i / 8);
                    hi.push(pt(t + 0.0016 + Math.sin(i / 8 * Math.PI) * 0.006, s * w * f));
                }
                polyPts(hi, 0.3, withAlpha(WHITE, 0.17));
            }
        }
    }

    /* ---------- boot / spoiler ---------- */
    function drawBoot() {
        fillPts(glassBand(0.702, 0.904, 0.70, 0.775, 0.005, 16), withAlpha(BODY_HI, 0.95));
        fillPts(band(0.71, 0.89, 0.16, 0.47, -1, 0, 12), withAlpha('#D8E2E8', 0.04));
        const bootSeam = [];
        for (let i = 0; i <= 10; i++) {
            const s = i / 10, w = halfWidthAt(0.698);
            bootSeam.push(pt(0.700, lerp(-w * 0.74, w * 0.74, s)));
        }
        polyPts(bootSeam, 0.8, withAlpha('#020406', 0.6));
        for (let sd = -1; sd <= 1; sd += 2) {
            const seam = [];
            for (let i = 0; i <= 14; i++) {
                const t = lerp(0.706, 0.902, i / 14), w = halfWidthAt(t);
                seam.push(pt(t, sd * w * 0.735));
            }
            polyPts(seam, 0.5, withAlpha(WHITE, 0.13));
        }
        // slim spoiler lip
        fillPts(glassBand(0.888, 0.912, 0.80, 0.795, -0.004, 8), '#070B0E');
        fillPts(glassBand(0.888, 0.895, 0.35, 0.79, 0.001, 10), withAlpha('#EDF5FA', 0.18));
        linePts([CAR_X + CAR_L * 0.889, CAR_CY - 0.78 * CAR_W2], [CAR_X + CAR_L * 0.908, CAR_CY - 0.78 * CAR_W2],
            0.7, withAlpha(WHITE, 0.28));
        linePts([CAR_X + CAR_L * 0.889, CAR_CY + 0.78 * CAR_W2], [CAR_X + CAR_L * 0.908, CAR_CY + 0.78 * CAR_W2],
            0.7, withAlpha(WHITE, 0.16));
        roundel(CAR_X + CAR_L * 0.902, CAR_CY, 3.9);
        // tiny M tricolour badge under the boot roundel
        mBars(CAR_X + CAR_L * 0.902 - 2.6, CAR_CY + 6.6, 0.55, false);
        // reversing camera
        circlePts(CAR_X + CAR_L * 0.918, CAR_CY, 1.3, withAlpha('#020406', 0.95));
        circlePts(CAR_X + CAR_L * 0.918, CAR_CY, 0.55, withAlpha(M_ICE, 0.4));
    }

    /* ---------- front end ---------- */
    function drawFrontFascia() {
        // dark lower bumper plane behind the lights and grille
        fillPts([pt(0.002, -0.76 * CAR_W2), pt(0.030, -0.88 * CAR_W2),
            pt(0.036, 0.88 * CAR_W2), pt(0.002, 0.76 * CAR_W2)], withAlpha('#080C10', 0.55));
        for (let s = -1; s <= 1; s += 2) {
            const housing = [
                pt(0.004, s * 0.42 * CAR_W2), pt(0.021, s * 0.45 * CAR_W2),
                pt(0.038, s * 0.69 * CAR_W2), pt(0.031, s * 0.83 * CAR_W2),
                pt(0.008, s * 0.76 * CAR_W2),
            ];
            fillPts(housing, '#0A131A');
            fillPts(housing, withAlpha(M_ICE, 0.055));
            polyPts(housing.concat([housing[0]]), 0.7, withAlpha(WHITE, 0.62));
            // illuminated G20-style L signature
            const drl1 = [
                [CAR_X + CAR_L * 0.009, CAR_CY + s * 0.54 * CAR_W2],
                [CAR_X + CAR_L * 0.020, CAR_CY + s * 0.57 * CAR_W2],
                [CAR_X + CAR_L * 0.024, CAR_CY + s * 0.73 * CAR_W2],
            ];
            const drl2 = [
                [CAR_X + CAR_L * 0.014, CAR_CY + s * 0.62 * CAR_W2],
                [CAR_X + CAR_L * 0.029, CAR_CY + s * 0.66 * CAR_W2],
            ];
            polyPts(drl1, 2.7, withAlpha(M_ICE, 0.16));
            polyPts(drl1, 1.4, withAlpha('#F5FBFF', 0.96));
            polyPts(drl2, 0.9, withAlpha('#F5FBFF', 0.62));
            linePts([CAR_X + CAR_L * 0.033, CAR_CY + s * 0.70 * CAR_W2],
                [CAR_X + CAR_L * 0.037, CAR_CY + s * 0.78 * CAR_W2], 1.0, withAlpha(AMBER, 0.72));
            // sharp outer bumper intake edge
            linePts([CAR_X + CAR_L * 0.003, CAR_CY + s * 0.77 * CAR_W2],
                [CAR_X + CAR_L * 0.025, CAR_CY + s * 0.90 * CAR_W2], 0.6, withAlpha(WHITE, 0.26));
        }
        // twin kidney grille, chrome-framed, sitting proud of the nose
        fillPts([pt(0.001, -0.33 * CAR_W2), pt(0.012, -0.38 * CAR_W2),
            pt(0.012, 0.38 * CAR_W2), pt(0.001, 0.33 * CAR_W2)], withAlpha('#020507', 0.9));
        const gx = CAR_X + 1.8, gw = 7.8, gh = 11.4;
        for (let s = -1; s <= 1; s += 2) {
            const gy = CAR_CY + s * 7.3 - gh / 2;
            cv.roundRect(X(gx), Y(gy), FS(gw), FS(gh), FS(1.9), withAlpha('#030608', 0.99));
            cv.strokeRoundRect(X(gx), Y(gy), FS(gw), FS(gh), FS(1.9), FS(0.8), withAlpha(CHROME, 0.78));
            for (let i = 1; i <= 5; i++) {
                const yy = gy + (gh * i) / 6;
                linePts([gx + 1.3, yy], [gx + gw - 1.3, yy], 0.5, withAlpha('#798791', 0.7));
            }
            // slim chrome highlight on each kidney's outer edge
            linePts([gx + 0.8, gy + 1.4], [gx + 0.8, gy + gh - 1.4], 0.3, withAlpha(WHITE, 0.55));
        }
        // thin splitter highlight + tiny M bars in the centre intake
        const split = [];
        for (let i = 0; i <= 12; i++) {
            const s = i / 12, w = halfWidthAt(0.018);
            split.push(pt(0.012, lerp(-w * 0.66, w * 0.66, s)));
        }
        polyPts(split, 1.0, withAlpha(WHITE, 0.34));
        mBars(CAR_X + 2.6, CAR_CY, 0.9, true);
        // corner intakes with a fine white lip
        for (let s = -1; s <= 1; s += 2) {
            fillPts([pt(0.003, s * 0.80 * CAR_W2), pt(0.024, s * 0.92 * CAR_W2),
                pt(0.031, s * 0.96 * CAR_W2), pt(0.018, s * 0.84 * CAR_W2)], withAlpha('#05090C', 0.8));
            const intakeA = pt(0.003, s * 0.80 * CAR_W2);
            const intakeB = pt(0.030, s * 0.94 * CAR_W2);
            linePts(intakeA, intakeB, 0.5, withAlpha(WHITE, 0.22));
        }
    }

    /* ---------- rear end ---------- */
    function drawRearFascia() {
        for (let s = -1; s <= 1; s += 2) {
            const lamp = [
                pt(0.925, s * 0.44 * CAR_W2), pt(0.978, s * 0.50 * CAR_W2),
                pt(0.983, s * 0.79 * CAR_W2), pt(0.948, s * 0.84 * CAR_W2),
            ];
            fillPts(lamp, '#12060A');
            polyPts(lamp.concat([lamp[0]]), 0.65, withAlpha('#7A2C35', 0.52));
            const bar = [
                [CAR_X + CAR_L * 0.938, CAR_CY + s * 0.52 * CAR_W2],
                [CAR_X + CAR_L * 0.972, CAR_CY + s * 0.55 * CAR_W2],
                [CAR_X + CAR_L * 0.975, CAR_CY + s * 0.76 * CAR_W2],
            ];
            polyPts(bar, 2.7, withAlpha(M_RED, 0.11));
            polyPts(bar, 1.15, withAlpha(M_RED, 0.98));
            polyPts([[bar[0][0] - 2.4, bar[0][1]], [bar[1][0] - 0.8, bar[1][1]]], 0.7, withAlpha('#FF8A93', 0.55));
            linePts([CAR_X + CAR_L * 0.933, CAR_CY + s * 0.48 * CAR_W2],
                [CAR_X + CAR_L * 0.975, CAR_CY + s * 0.51 * CAR_W2], 0.45, withAlpha(WHITE, 0.22));
            linePts([CAR_X + CAR_L * 0.955, CAR_CY + s * 0.60 * CAR_W2],
                [CAR_X + CAR_L * 0.975, CAR_CY + s * 0.64 * CAR_W2], 0.7, withAlpha(M_RED, 0.5));
        }
        linePts([CAR_X + CAR_L * 0.948, CAR_CY - 0.50 * CAR_W2],
            [CAR_X + CAR_L * 0.948, CAR_CY + 0.50 * CAR_W2], 0.6, withAlpha(CHROME, 0.24));
        fillPts(glassBand(0.982, 0.998, 0.68, 0.62, 0, 8), withAlpha('#030507', 0.92));
        for (let s = -1; s <= 1; s += 2) {
            circlePts(CAR_X + CAR_L * 0.989, CAR_CY + s * 0.39 * CAR_W2, 2.9, withAlpha('#030507', 0.95));
            circlePts(CAR_X + CAR_L * 0.989, CAR_CY + s * 0.39 * CAR_W2, 2.1, withAlpha(CHROME, 0.52));
            circlePts(CAR_X + CAR_L * 0.989, CAR_CY + s * 0.39 * CAR_W2, 1.1, '#05080B');
        }
    }

    /* ---------- side details / M gills ---------- */
    function drawSideDetails() {
        for (let s = -1; s <= 1; s += 2) {
            for (let j = 0; j < 2; j++) {
                const t = j === 0 ? 0.447 : 0.571;
                const x0 = CAR_X + CAR_L * t, w = halfWidthAt(t);
                cv.roundRect(X(x0), Y(CAR_CY + s * w * 0.905 - 1.0), FS(5.0), FS(1.9), FS(0.9),
                    withAlpha('#05090C', 0.9));
                linePts([x0 + 0.8, CAR_CY + s * w * 0.905 - 0.35], [x0 + 4.2, CAR_CY + s * w * 0.905 - 0.35],
                    0.45, withAlpha(WHITE, 0.28));
            }
            // BMW M side gill behind the front wheel: dark recess + tricolour bars
            const gt = 0.305, gx = CAR_X + CAR_L * gt, gy = CAR_CY + s * halfWidthAt(gt) * 0.855;
            fillPts([[gx - 2.8, gy - 4.2], [gx + 3.4, gy - 4.2], [gx + 4.6, gy + 4.2], [gx - 2.0, gy + 4.2]],
                withAlpha('#05090C', 0.85));
            polyPts([[gx - 2.8, gy - 4.2], [gx + 3.4, gy - 4.2], [gx + 4.6, gy + 4.2], [gx - 2.0, gy + 4.2],
                [gx - 2.8, gy - 4.2]], 0.5, withAlpha(WHITE, 0.20));
            for (let i = 0; i < 3; i++) {
                const xx = gx - 1.7 + i * 1.7;
                linePts([xx, gy - 3.1], [xx + 1.0, gy + 3.1], 0.85, [M_ICE, M_BLUE, M_RED][i]);
            }
            // tiny white fender vent slash
            linePts([CAR_X + CAR_L * 0.287, CAR_CY + s * 0.82 * CAR_W2],
                [CAR_X + CAR_L * 0.296, CAR_CY + s * 0.83 * CAR_W2], 0.5, withAlpha(WHITE, 0.25));
        }
        // fuel flap (right side)
        const t = 0.690, w = halfWidthAt(t);
        circlePts(CAR_X + CAR_L * t, CAR_CY - w * 0.72, 3.6, withAlpha('#05090C', 0.9));
        arcPts(CAR_X + CAR_L * t, CAR_CY - w * 0.72, 3.1, 3.7, 0, 360, withAlpha(WHITE, 0.25));
        linePts([CAR_X + CAR_L * t - 2.3, CAR_CY - w * 0.72 + 0.8],
            [CAR_X + CAR_L * t + 1.1, CAR_CY - w * 0.72 + 0.8], 0.45, withAlpha(WHITE, 0.30));
        // rear bumper chrome whisker
        linePts([CAR_X + CAR_L * 0.962, CAR_CY - 0.85 * CAR_W2],
            [CAR_X + CAR_L * 0.977, CAR_CY - 0.82 * CAR_W2], 0.6, withAlpha(CHROME, 0.35));
    }

    /* ---------- mirrors ---------- */
    function drawMirrors() {
        for (let s = -1; s <= 1; s += 2) {
            const t = 0.342, x0 = CAR_X + CAR_L * t, w = halfWidthAt(t);
            linePts([x0, CAR_CY + s * (w - 2)], [x0 + 4.2, CAR_CY + s * (w + 5.2)], 2.3, BODY_HI);
            linePts([x0 + 0.3, CAR_CY + s * (w - 1.3)], [x0 + 3.8, CAR_CY + s * (w + 4.2)],
                0.7, withAlpha(TRIM_HI, 0.4));
            const mirror = [
                [x0 + 1.0, CAR_CY + s * (w + 0.6)],
                [x0 + 2.0, CAR_CY + s * (w + 8.4)],
                [x0 + 11.0, CAR_CY + s * (w + 9.0)],
                [x0 + 13.2, CAR_CY + s * (w + 2.2)],
                [x0 + 8.8, CAR_CY + s * (w - 0.9)],
            ];
            fillPts(mirror, BODY_HI);
            fillPts([[x0 + 8.2, CAR_CY + s * (w + 1.0)], [x0 + 11.4, CAR_CY + s * (w + 8.2)],
                [x0 + 12.7, CAR_CY + s * (w + 2.6)]], withAlpha('#08141C', 0.96));
            linePts([x0 + 9.3, CAR_CY + s * (w + 2.0)], [x0 + 11.5, CAR_CY + s * (w + 7.0)],
                0.6, withAlpha(M_ICE, 0.28));
            linePts([x0 + 1.9, CAR_CY + s * (w + 4.0)], [x0 + 3.4, CAR_CY + s * (w + 8.0)],
                0.7, withAlpha(AMBER, 0.65));
            polyPts(mirror.concat([mirror[0]]), 0.7, withAlpha('#05090C', 0.85));
            // M tricolour on the outer mirror cap, a tiny authentic cue
            for (let i = 0; i < 3; i++) {
                const xx = x0 + 2.4 + i * 1.25;
                linePts([xx, CAR_CY + s * (w + 7.4)], [xx + 0.7, CAR_CY + s * (w + 4.9)],
                    0.7, [M_ICE, M_BLUE, M_RED][i]);
            }
        }
    }

    /* ---------- BMW roundel ---------- */
    function roundel(cx, cy, r) {
        circlePts(cx, cy, r, '#0A0E12');
        arcPts(cx, cy, 0, r * 0.90, 0, 90, '#EDF4F8');
        arcPts(cx, cy, 0, r * 0.90, 180, 270, '#EDF4F8');
        arcPts(cx, cy, 0, r * 0.90, 90, 180, M_BLUE);
        arcPts(cx, cy, 0, r * 0.90, 270, 360, M_BLUE);
        arcPts(cx, cy, r * 0.84, r, 0, 360, withAlpha('#D6DFE5', 0.85));
        circlePts(cx, cy, r * 0.16, withAlpha('#0A0E12', 0.9));
    }

    /* ---------- callouts / legend ---------- */
    function drawCallouts() {
        for (let i = 0; i < callouts.length; i++) {
            drawOneCallout(callouts[i]);
            const c = callouts[i], ex = c.leaderEnd[0], ey = c.leaderEnd[1];
            circlePts(ex, ey, 2.4, withAlpha('#020406', 0.85));
            circlePts(ex, ey, 1.35, c.color);
        }

        // top strip: direction arrow and state legend
        const y0 = 15.8;
        linePts([207, y0 - 4], [195, y0 - 4], 1.1, withAlpha(WHITE, 0.65));
        linePts([195, y0 - 4], [200, y0 - 7.5], 1.1, withAlpha(WHITE, 0.65));
        linePts([195, y0 - 4], [200, y0 - 0.5], 1.1, withAlpha(WHITE, 0.65));
        textAt('ПЕРЕД', 212, y0, 8.9, DIM, 'bold', 'left', 1.25);

        let lx = 300;
        const items = [['в норме', M_ICE], ['внимание', AMBER], ['критично', M_RED]];
        for (let i = 0; i < items.length; i++) {
            if (i) linePts([lx - 13, y0 - 4.4], [lx - 13, y0 - 0.6], 0.7, withAlpha('#3B444B', 0.9));
            circlePts(lx, y0 - 4.4, 2.05, items[i][1]);
            textAt(items[i][0], lx + 5.2, y0, 8.6, DIM, 'label', 'left', 0.3);
            lx += 5.2 + measure(items[i][0], 8.6, 'label', 0.3) / S + 23;
        }
        // units footnote, centered between the callout columns
        textAt('ДАВЛЕНИЕ · ' + pressU + '          ТЕМПЕРАТУРА · ' + tempU, 364, 166.5, 8.1,
            withAlpha(DIM, 0.9), 'bold', 'center', 0.75);
    }

    function drawOneCallout(c) {
        const t = tyres[c.key];
        const isLeft = c.side === 'left';
        const edge = isLeft ? leftEdge : rightEdge;
        const align = isLeft ? 'right' : 'left';
        const top = c.top;
        const valueBaseline = c.valBaseline;
        const status = c.color;

        // coloured status rail sits between the text and the car
        const railX = isLeft ? 181.5 : 545.8;
        cv.roundRect(X(railX), Y(valueBaseline - 21.5), FS(2.2), FS(23), FS(1.1),
            status === DIM ? withAlpha(DIM, 0.32) : withAlpha(status, 0.9));

        // header
        const headerSize = fitSize(c.header, 9.2, 150, 'bold', 1.05, 7.4);
        textAt(c.header, edge, top + 14, headerSize, withAlpha(DIM, t.p === null ? 0.65 : 0.98),
            'bold', align, 1.05);

        // pressure + unit
        const valStr = t.value === null ? '—' : t.value;
        let vSize = 27, valW = measure(valStr, vSize, t.value === null ? 'label' : 'num', 0);
        const unitSize = 10.5, unitW = measure(pressU, unitSize, 'bold', 0.15);
        while (vSize > 17 && valW + unitW + 4.5 > 148) {
            vSize -= 1;
            valW = measure(valStr, vSize, t.value === null ? 'label' : 'num', 0);
        }
        const unitColor = t.value === null ? withAlpha(DIM, 0.5) : withAlpha(status === DIM ? DIM : status, 0.95);
        if (isLeft) {
            const x0 = edge - unitW - 4.5 - valW;
            textAt(valStr, x0, valueBaseline, vSize, t.value === null ? withAlpha(DIM, 0.65) : WHITE,
                t.value === null ? 'label' : 'num', 'left', 0);
            textAt(pressU, x0 + valW + 4.5, valueBaseline, unitSize, unitColor, 'bold', 'left', 0.15);
        } else {
            textAt(valStr, edge, valueBaseline, vSize, t.value === null ? withAlpha(DIM, 0.65) : WHITE,
                t.value === null ? 'label' : 'num', 'left', 0);
            textAt(pressU, edge + valW + 4.5, valueBaseline, unitSize, unitColor, 'bold', 'left', 0.15);
        }

        // temperature · target
        let meta = '';
        if (t.temp !== null) meta += t.temp + ' ' + tempU;
        if (t.target !== null) {
            if (meta) meta += '   ·   ';
            meta += 'норма ' + t.target;
        }
        if (!meta && t.p === null) meta = 'нет данных';
        if (meta) {
            const mSize = fitSize(meta, 10.0, 148, 'label', 0.1, 7.8);
            textAt(meta, edge, top + 59, mSize, withAlpha(DIM, 0.95), 'label', align, 0.1);
        }
    }
}

module.exports = { drawCarTyres: drawCarTyres };