'use strict';
/**
 * car_view.js - вид автомобиля сверху (перед по направлению вверх) с давлением, температурой
 * и целевым давлением каждого колеса. Рисуется только примитивами Canvas/Recorder.
 *
 *   drawCarTyres(cv, x, y, w, h, data, opts)
 *     data = { pFL,pFR,pRL,pRR (бар), ptFL.. (бар), tFL.. (°C) }
 *     opts = { press(v), pressU, temp(v), tempU, decimals, now }
 */
const WHITE = '#F4F7FB', DIM = '#8A96A3', MBLUE = '#7FB8FF', MDBLUE = '#2E6DE0', MRED = '#E7222E', AMBER = '#FFB630', CORAL = '#FF4057';
const BODY = '#1B232C', BODY_HI = '#2A3540', BODY_LINE = '#4B5B6A', GLASS = '#08141E', GLASS_HI = '#1E3E56', TYRE = '#05070A', RIM = '#8A98A5';

function rgba(c, a) {
    let s = String(c || '#ffffff').replace('#', '');
    if (s.length === 3) s = s.split('').map((x) => x + x).join('');
    const n = parseInt(s.slice(0, 6), 16) || 0;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, Math.max(0, Math.min(255, Math.round((a == null ? 1 : a) * 255)))];
}

function drawCarTyres(cv, x, y, w, h, data, opts) {
    const o = opts || {}, d = data || {};
    const s = Math.min(w / 400, h / 400);
    const ox = x + (w - 400 * s) / 2, oy = y + (h - 400 * s) / 2;
    const X = (v) => ox + v * s, Y = (v) => oy + v * s, F = (v) => v * s;
    const pt = (v) => [X(v[0]), Y(v[1])];
    const fill = (pts, c) => cv.fill(pts.map(pt), c);
    const line = (a, b, wd, c) => cv.line(X(a[0]), Y(a[1]), X(b[0]), Y(b[1]), F(wd), c);
    const poly = (pts, wd, c) => cv.polyline(pts.map(pt), F(wd), c);
    const text = (str, px, py, size, c, font, align, spacing, literal) => cv.text(String(str), X(px), Y(py), F(size), c, { font: font || 'label', align: align || 'left', spacing: spacing == null ? 0 : spacing * s, literal: literal !== false });
    const circle = (cx, cy, r, c) => cv.circle(X(cx), Y(cy), F(r), c);
    const rr = (rx, ry, rw, rh, rad, c) => cv.roundRect(X(rx), Y(ry), F(rw), F(rh), F(rad), c);
    const srr = (rx, ry, rw, rh, rad, wd, c) => cv.strokeRoundRect(X(rx), Y(ry), F(rw), F(rh), F(rad), F(wd), c);

    const press = typeof o.press === 'function' ? o.press : (v) => v;
    const temp = typeof o.temp === 'function' ? o.temp : (v) => v;
    const pressU = o.pressU || 'бар', tempU = o.tempU || '°C', dec = o.decimals == null ? 1 : o.decimals;
    const vals = {
        FL: { p: d.pFL, pt: d.ptFL, t: d.tFL }, FR: { p: d.pFR, pt: d.ptFR, t: d.tFR },
        RL: { p: d.pRL, pt: d.ptRL, t: d.tRL }, RR: { p: d.pRR, pt: d.ptRR, t: d.tRR },
    };
    const num = (v) => typeof v === 'number' && isFinite(v);

    const cx = 200;
    /* стрелка «ПЕРЕД» */
    text('ПЕРЕД', cx, 10, 11, DIM, 'bold', 'center', 0.8);
    fill([[cx, 15], [cx - 5, 22], [cx - 1.6, 22], [cx - 1.6, 30], [cx + 1.6, 30], [cx + 1.6, 22], [cx + 5, 22]], DIM);

    /* тень под автомобилем */
    const shadow = [];
    for (let i = 0; i <= 24; i++) { const a = (i / 24) * Math.PI * 2; shadow.push([cx + Math.cos(a) * 76, 208 + Math.sin(a) * 174 + 5]); }
    fill(shadow, rgba('#000000', 0.35));

    /* кузов: симметричный контур (перед сверху) */
    const half = [[42, 46], [48, 53], [62, 58], [90, 62], [130, 66], [175, 68], [250, 68], [300, 67], [335, 63], [354, 58], [365, 52], [371, 38]];
    const contour = [];
    half.forEach(([yy, hw]) => contour.push([cx - hw, yy]));
    for (let i = half.length - 1; i >= 0; i--) contour.push([cx + half[i][1], half[i][0]]);
    fill(contour, BODY);
    poly(contour.concat([contour[0]]), 1.8, BODY_LINE);
    /* блики по бокам */
    poly([[cx - 59, 72], [cx - 64, 130], [cx - 65, 300], [cx - 57, 356]], 1.2, rgba(BODY_HI, 0.9));
    poly([[cx + 59, 72], [cx + 64, 130], [cx + 65, 300], [cx + 57, 356]], 1.2, rgba(BODY_HI, 0.9));

    /* капот */
    fill([[cx - 56, 52], [cx + 56, 52], [cx + 62, 146], [cx - 62, 146]], '#202A34');
    poly([[cx - 56, 52], [cx + 56, 52], [cx + 62, 146], [cx - 62, 146], [cx - 56, 52]], 1, rgba(BODY_HI, 0.8));
    line([cx - 26, 58], [cx - 34, 142], 1, rgba('#0C1117', 0.8));
    line([cx + 26, 58], [cx + 34, 142], 1, rgba('#0C1117', 0.8));

    /* фары и решётка */
    fill([[cx - 48, 54], [cx - 30, 50], [cx - 28, 62], [cx - 46, 68]], '#DCEBFA');
    fill([[cx + 48, 54], [cx + 30, 50], [cx + 28, 62], [cx + 46, 68]], '#DCEBFA');
    line([cx - 46, 56], [cx - 30, 53], 1, '#FFFFFF');
    line([cx + 46, 56], [cx + 30, 53], 1, '#FFFFFF');
    rr(cx - 22, 42, 20, 15, 4, '#04070A'); srr(cx - 22, 42, 20, 15, 4, 1.2, '#5C6C7B');
    rr(cx + 2, 42, 20, 15, 4, '#04070A'); srr(cx + 2, 42, 20, 15, 4, 1.2, '#5C6C7B');
    for (let i = 0; i < 4; i++) { line([cx - 20, 45 + i * 3], [cx - 4, 45 + i * 3], 0.7, rgba('#5C6C7B', 0.6)); line([cx + 4, 45 + i * 3], [cx + 20, 45 + i * 3], 0.7, rgba('#5C6C7B', 0.6)); }

    /* зеркала */
    fill([[cx - 66, 164], [cx - 78, 170], [cx - 78, 180], [cx - 66, 178]], BODY);
    poly([[cx - 66, 164], [cx - 78, 170], [cx - 78, 180], [cx - 66, 178]], 1, BODY_LINE);
    fill([[cx + 66, 164], [cx + 78, 170], [cx + 78, 180], [cx + 66, 178]], BODY);
    poly([[cx + 66, 164], [cx + 78, 170], [cx + 78, 180], [cx + 66, 178]], 1, BODY_LINE);

    /* лобовое стекло */
    fill([[cx - 50, 150], [cx + 50, 150], [cx + 60, 198], [cx - 60, 198]], GLASS);
    poly([[cx - 50, 150], [cx + 50, 150], [cx + 60, 198], [cx - 60, 198], [cx - 50, 150]], 1.3, '#3A5568');
    fill([[cx - 42, 155], [cx - 4, 155], [cx - 26, 194], [cx - 52, 194]], rgba(GLASS_HI, 0.55));
    line([cx - 30, 156], [cx - 48, 194], 1, rgba(MBLUE, 0.35));

    /* крыша с полосами M */
    fill([[cx - 60, 203], [cx + 60, 203], [cx + 58, 289], [cx - 58, 289]], '#141B22');
    poly([[cx - 60, 203], [cx + 60, 203], [cx + 58, 289], [cx - 58, 289], [cx - 60, 203]], 1.2, rgba(BODY_HI, 0.9));
    fill([[cx - 10, 206], [cx - 6, 206], [cx - 6, 286], [cx - 10, 286]], rgba(MBLUE, 0.9));
    fill([[cx - 4, 206], [cx, 206], [cx, 286], [cx - 4, 286]], rgba(MDBLUE, 0.95));
    fill([[cx + 2, 206], [cx + 6, 206], [cx + 6, 286], [cx + 2, 286]], rgba(MRED, 0.95));
    /* боковые стёкла */
    fill([[cx - 61, 208], [cx - 54, 208], [cx - 54, 284], [cx - 59, 284]], '#0A1822');
    fill([[cx + 61, 208], [cx + 54, 208], [cx + 54, 284], [cx + 59, 284]], '#0A1822');

    /* заднее стекло и крышка багажника */
    fill([[cx - 58, 294], [cx + 58, 294], [cx + 48, 336], [cx - 48, 336]], GLASS);
    poly([[cx - 58, 294], [cx + 58, 294], [cx + 48, 336], [cx - 48, 336], [cx - 58, 294]], 1.2, '#3A5568');
    fill([[cx - 48, 342], [cx + 48, 342], [cx + 42, 360], [cx - 42, 360]], '#1D2731');
    /* фонари */
    fill([[cx - 54, 346], [cx - 34, 347], [cx - 34, 357], [cx - 52, 360]], MRED);
    fill([[cx + 54, 346], [cx + 34, 347], [cx + 34, 357], [cx + 52, 360]], MRED);
    rr(cx - 18, 354, 36, 5, 2, '#0B1016');

    /* колёса: ось вращения вдоль движения (вертикальные), по бокам кузова */
    const wheels = [
        { k: 'FL', wx: cx - 70, wy: 120, side: -1 }, { k: 'FR', wx: cx + 70, wy: 120, side: 1 },
        { k: 'RL', wx: cx - 70, wy: 298, side: -1 }, { k: 'RR', wx: cx + 70, wy: 298, side: 1 },
    ];
    wheels.forEach((wh) => {
        const rx = wh.wx - 13, ry = wh.wy - 32;
        rr(rx, ry, 26, 64, 8, TYRE); srr(rx, ry, 26, 64, 8, 1.4, '#2D3741');
        rr(rx + 5, ry + 8, 16, 48, 5, '#10161C');
        for (let i = 0; i < 5; i++) {
            const sy = ry + 12 + i * 8.5;
            line([wh.wx, sy + 3], [wh.wx - 5, sy], 1, rgba(RIM, 0.75));
            line([wh.wx, sy + 3], [wh.wx + 5, sy], 1, rgba(RIM, 0.75));
        }
        line([wh.wx, ry + 10], [wh.wx, ry + 54], 1.4, rgba(RIM, 0.85));
        rr(rx + (wh.side < 0 ? -4 : 22), ry + 20, 8, 22, 3, MRED);
    });

    /* выноски */
    const callout = (key, side, top) => {
        const v = vals[key];
        const pv = num(v.p) ? v.p : null, ptv = num(v.pt) ? v.pt : null, tv = num(v.t) ? v.t : null;
        let col = DIM;
        if (pv !== null && ptv !== null && ptv > 0) { const r = pv / ptv; col = (r < 0.88 || r > 1.15) ? CORAL : (r < 0.95 || r > 1.08) ? AMBER : MBLUE; }
        else if (pv !== null) { const b = press(pv); col = (b < 1.8 || b > 3.2) ? AMBER : MBLUE; }
        const edge = side < 0 ? 96 : 304, align = side < 0 ? 'right' : 'left';
        const railX = side < 0 ? 100 : 294;
        rr(railX, top + 4, 2.5, 60, 1.2, rgba(col, 0.95));
        const header = (top < 200 ? 'ПЕРЕД · ' : 'ЗАД · ') + (side < 0 ? 'ЛЕВО' : 'ПРАВО');
        text(header, edge, top + 10, 11, DIM, 'bold', align, 0.5);
        const pStr = pv === null ? '—' : press(pv).toFixed(dec);
        const pw = text(pStr, edge, top + 44, 34, pv === null ? rgba(DIM, 0.7) : WHITE, 'num', align, 0);
        const ux = edge + (side < 0 ? -(pw + 5) : (pw + 5));
        text(pressU, edge + (side < 0 ? -pw - 5 : pw + 5), top + 42, 13, col, 'bold', align, 0.1);
        const tStr = tv === null ? '— ' + tempU : temp(tv).toFixed(0) + ' ' + tempU;
        text(tStr, edge, top + 63, 13, tv === null ? DIM : WHITE, 'label', align, 0.1);
        const tgStr = ptv === null ? 'норма —' : 'норма ' + press(ptv).toFixed(dec);
        text(tgStr, edge, top + 79, 12, DIM, 'label', align, 0.1);
        /* линия к колесу */
        const wheel = wheels.find((ww) => ww.k === key);
        const lx0 = side < 0 ? railX - 2 : railX + 4, lx1 = side < 0 ? wheel.wx - 15 : wheel.wx + 15;
        line([lx0, top + 34], [lx1, top + 34], 0.8, rgba(col, 0.6));
        circle(lx1, top + 34, 2.2, col);
    };
    callout('FL', -1, 78); callout('FR', 1, 78);
    callout('RL', -1, 256); callout('RR', 1, 256);

    text('ДАВЛЕНИЕ · ' + String(pressU).toUpperCase() + ' · ТЕМПЕРАТУРА · ' + String(tempU).toUpperCase(), cx, 392, 10, rgba(DIM, 0.85), 'bold', 'center', 0.7);
}

module.exports = { drawCarTyres };
