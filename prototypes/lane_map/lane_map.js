/* Lane Map prototype — offline 3D lane-grid renderer.
 * Pure Canvas 2D. No dependencies, no vehicle access, no network.
 * Draws either the HUD layer (800x480, visible window 560x280 at 120,100)
 * or the cluster centre map (1088x480, target "map").
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.LaneMap = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const TAU = Math.PI * 2;
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const lerp = (a, b, t) => a + (b - a) * t;

    const LANE_W = 3.12;                 // one lane, metres
    const ROAD_HALF = LANE_W * 2.5;      // five lanes
    const CENTER_HALF = LANE_W * 0.5;
    const FAR = 170;                     // road length drawn ahead, metres
    const GRID = 4.4;                    // transverse grid spacing, metres
    const CURVE_K = 0.00048;             // bend per metre squared at steer = 1

    const CONFIG = {
        cluster: {
            kind: 'cluster', w: 1088, h: 480,
            x: 0, y: 0, viewW: 1088, viewH: 480,
            horizonY: 8, egoY: 472, focal: 1100, dEgo: 15.8, centerX: 544, carW: 52,
        },
        hud: {
            kind: 'hud', w: 800, h: 480,
            // the part of the 800x480 HUD scene that is seen through the windshield
            x: 120, y: 100, viewW: 560, viewH: 280,
            horizonY: 108, egoY: 374, focal: 560, dEgo: 15.6, centerX: 400, carW: 34,
        },
    };

    function createProjector(cfg, curve) {
        const camH = (cfg.egoY - cfg.horizonY) * cfg.dEgo / cfg.focal;
        const camZ = -cfg.dEgo;
        const bend = (z) => curve * CURVE_K * z * z;
        const project = (x, z) => {
            const d = Math.max(1.2, z - camZ);
            return [cfg.centerX + cfg.focal * (x + bend(z)) / d, cfg.horizonY + cfg.focal * camH / d];
        };
        project.depth = (z) => Math.max(1.2, z - camZ);
        project.camH = camH;
        return project;
    }

    function bandPolygon(project, xl, xr, n) {
        const left = [];
        const right = [];
        for (let i = 0; i <= n; i++) {
            const z = FAR * Math.pow(i / n, 1.35);
            left.push(project(xl, z));
            right.push(project(xr, z));
        }
        return left.concat(right.reverse());
    }

    function fillPoly(ctx, pts, fill) {
        if (!pts.length) return;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
    }

    function strokeSeg(ctx, a, b, width, color) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
    }

    function roundRectPath(ctx, x, y, w, h, r) {
        r = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }

    function drawClusterBackdrop(ctx, cfg) {
        const g = ctx.createLinearGradient(0, 0, 0, cfg.h);
        g.addColorStop(0, '#010308');
        g.addColorStop(0.46, '#020713');
        g.addColorStop(1, '#01040c');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, cfg.w, cfg.h);

        const hg = ctx.createRadialGradient(cfg.centerX, cfg.horizonY + 46, 0, cfg.centerX, cfg.horizonY + 46, cfg.w * 0.56);
        hg.addColorStop(0, 'rgba(28, 78, 205, 0.27)');
        hg.addColorStop(0.4, 'rgba(12, 38, 110, 0.13)');
        hg.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = hg;
        ctx.fillRect(0, 0, cfg.w, cfg.h);
    }

    function drawRoad(ctx, cfg, project) {
        const road = bandPolygon(project, -ROAD_HALF, ROAD_HALF, 44);
        const rg = ctx.createLinearGradient(0, cfg.egoY, 0, cfg.horizonY);
        rg.addColorStop(0, 'rgba(18, 58, 160, 0.36)');
        rg.addColorStop(0.34, 'rgba(10, 36, 110, 0.23)');
        rg.addColorStop(0.72, 'rgba(6, 20, 66, 0.10)');
        rg.addColorStop(1, 'rgba(2, 8, 28, 0)');
        fillPoly(ctx, road, rg);

        const center = bandPolygon(project, -CENTER_HALF, CENTER_HALF, 44);
        const cg = ctx.createLinearGradient(0, cfg.egoY, 0, cfg.horizonY);
        cg.addColorStop(0, 'rgba(78, 156, 255, 0.80)');
        cg.addColorStop(0.22, 'rgba(44, 116, 255, 0.64)');
        cg.addColorStop(0.52, 'rgba(24, 78, 222, 0.42)');
        cg.addColorStop(0.80, 'rgba(12, 40, 140, 0.16)');
        cg.addColorStop(1, 'rgba(4, 14, 54, 0)');
        fillPoly(ctx, center, cg);

        const innerHalf = CENTER_HALF * 0.34;
        const core = bandPolygon(project, -innerHalf, innerHalf, 36);
        const ig = ctx.createLinearGradient(0, cfg.egoY, 0, cfg.horizonY);
        ig.addColorStop(0, 'rgba(160, 220, 255, 0.22)');
        ig.addColorStop(0.42, 'rgba(90, 170, 255, 0.10)');
        ig.addColorStop(1, 'rgba(40, 100, 255, 0)');
        fillPoly(ctx, core, ig);
    }

    function drawTransverse(ctx, cfg, project, phase) {
        const maxK = Math.ceil(FAR / GRID) + 1;
        for (let k = -1; k <= maxK; k++) {
            const z = k * GRID - phase;
            if (z < 0.1 || z > FAR) continue;
            const t = z / FAR;
            const fade = Math.pow(1 - t, 0.55);
            const d = project.depth(z);
            const lw = clamp(cfg.focal * 0.050 / d, 0.65, 4.6);
            const a = project(-ROAD_HALF, z);
            const b = project(ROAD_HALF, z);
            strokeSeg(ctx, a, b, lw * 2.5, 'rgba(35,95,255,' + (0.20 * fade).toFixed(3) + ')');
            strokeSeg(ctx, a, b, lw * 0.78, 'rgba(100,170,255,' + (0.78 * fade).toFixed(3) + ')');
            const c0 = project(-CENTER_HALF, z);
            const c1 = project(CENTER_HALF, z);
            strokeSeg(ctx, c0, c1, lw * 0.50, 'rgba(185,232,255,' + (0.62 * fade).toFixed(3) + ')');
        }
    }

    function drawLongitudinal(ctx, cfg, project) {
        const bounds = [-ROAD_HALF, -LANE_W * 1.5, -CENTER_HALF, CENTER_HALF, LANE_W * 1.5, ROAD_HALF];
        const N = 46;
        bounds.forEach((x, idx) => {
            const isCenter = idx === 2 || idx === 3;
            const isOuter = idx === 0 || idx === 5;
            const core = isCenter ? '178,228,255' : isOuter ? '72,138,255' : '98,168,255';
            const glow = isCenter ? '35,115,255' : '35,90,235';
            for (let i = 0; i < N; i++) {
                const z0 = FAR * i / N;
                const z1 = FAR * (i + 1) / N;
                const z = (z0 + z1) * 0.5;
                const t = z / FAR;
                const fade = Math.pow(1 - t, 0.62);
                const d = project.depth(z);
                const base = clamp(cfg.focal * (isCenter ? 0.072 : 0.050) / d, 0.65, isCenter ? 6.2 : 4.6);
                const p0 = project(x, z0);
                const p1 = project(x, z1);
                strokeSeg(ctx, p0, p1, base * 2.7, 'rgba(' + glow + ',' + ((isCenter ? 0.26 : 0.16) * fade).toFixed(3) + ')');
                strokeSeg(ctx, p0, p1, base * 0.85, 'rgba(' + core + ',' + ((isCenter ? 0.98 : 0.82) * fade).toFixed(3) + ')');
                if (isCenter) strokeSeg(ctx, p0, p1, base * 0.30, 'rgba(235,248,255,' + (0.70 * fade).toFixed(3) + ')');
            }
        });
    }

    function drawCarIcon(ctx, cx, bottom, w) {
        const h = w * 1.32;
        const top = bottom - h;
        ctx.save();

        // shadow and blue ground reflection
        ctx.fillStyle = 'rgba(0,0,0,0.58)';
        ctx.beginPath();
        ctx.ellipse(cx, bottom + w * 0.02, w * 0.58, w * 0.10, 0, 0, TAU);
        ctx.fill();
        const gr = ctx.createRadialGradient(cx, bottom, 1, cx, bottom, w * 0.82);
        gr.addColorStop(0, 'rgba(60,140,255,0.30)');
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = gr;
        ctx.beginPath();
        ctx.ellipse(cx, bottom, w * 0.72, w * 0.14, 0, 0, TAU);
        ctx.fill();

        // wheels
        ctx.fillStyle = '#03050a';
        [cx - w * 0.43, cx + w * 0.22].forEach((x) => {
            roundRectPath(ctx, x, top + h * 0.72, w * 0.21, h * 0.22, w * 0.05);
            ctx.fill();
        });

        const bodyBottom = top + h * 0.93;
        const bodyPath = () => {
            ctx.beginPath();
            ctx.moveTo(cx - w * 0.34, top + h * 0.04);
            ctx.quadraticCurveTo(cx - w * 0.38, top, cx - w * 0.27, top);
            ctx.lineTo(cx + w * 0.27, top);
            ctx.quadraticCurveTo(cx + w * 0.38, top, cx + w * 0.34, top + h * 0.04);
            ctx.lineTo(cx + w * 0.41, top + h * 0.33);
            ctx.lineTo(cx + w * 0.46, top + h * 0.57);
            ctx.quadraticCurveTo(cx + w * 0.49, bodyBottom, cx + w * 0.36, bodyBottom);
            ctx.lineTo(cx - w * 0.36, bodyBottom);
            ctx.quadraticCurveTo(cx - w * 0.49, bodyBottom, cx - w * 0.46, top + h * 0.57);
            ctx.lineTo(cx - w * 0.41, top + h * 0.33);
            ctx.closePath();
        };

        const bg = ctx.createLinearGradient(0, top, 0, bodyBottom);
        bg.addColorStop(0, '#1b2c44');
        bg.addColorStop(0.38, '#0e1929');
        bg.addColorStop(0.70, '#0a111c');
        bg.addColorStop(1, '#05070c');
        bodyPath();
        ctx.fillStyle = bg;
        ctx.fill();

        // blue rim lights from the lane
        ctx.save();
        bodyPath();
        ctx.clip();
        const rimL = ctx.createLinearGradient(cx - w * 0.52, 0, cx - w * 0.12, 0);
        rimL.addColorStop(0, 'rgba(110,180,255,0.65)');
        rimL.addColorStop(1, 'rgba(110,180,255,0)');
        ctx.fillStyle = rimL;
        ctx.fillRect(cx - w * 0.52, top, w * 0.40, h);
        const rimR = ctx.createLinearGradient(cx + w * 0.52, 0, cx + w * 0.12, 0);
        rimR.addColorStop(0, 'rgba(60,120,255,0.42)');
        rimR.addColorStop(1, 'rgba(60,120,255,0)');
        ctx.fillStyle = rimR;
        ctx.fillRect(cx + w * 0.12, top, w * 0.40, h);

        // rear window
        ctx.beginPath();
        ctx.moveTo(cx - w * 0.26, top + h * 0.14);
        ctx.lineTo(cx + w * 0.26, top + h * 0.14);
        ctx.lineTo(cx + w * 0.31, top + h * 0.36);
        ctx.quadraticCurveTo(cx, top + h * 0.40, cx - w * 0.31, top + h * 0.36);
        ctx.closePath();
        const wg = ctx.createLinearGradient(0, top + h * 0.14, 0, top + h * 0.40);
        wg.addColorStop(0, '#08101a');
        wg.addColorStop(0.6, '#0d2036');
        wg.addColorStop(1, '#0a1829');
        ctx.fillStyle = wg;
        ctx.fill();
        ctx.strokeStyle = 'rgba(140,195,255,0.35)';
        ctx.lineWidth = Math.max(0.6, w * 0.018);
        ctx.stroke();

        // roof highlight
        ctx.beginPath();
        ctx.moveTo(cx - w * 0.30, top + h * 0.03);
        ctx.lineTo(cx + w * 0.30, top + h * 0.03);
        ctx.strokeStyle = 'rgba(190,220,255,0.32)';
        ctx.lineWidth = Math.max(0.6, w * 0.018);
        ctx.stroke();

        // reflection on the rear window
        ctx.beginPath();
        ctx.moveTo(cx - w * 0.18, top + h * 0.155);
        ctx.lineTo(cx - w * 0.05, top + h * 0.155);
        ctx.lineTo(cx - w * 0.17, top + h * 0.365);
        ctx.lineTo(cx - w * 0.27, top + h * 0.345);
        ctx.closePath();
        ctx.fillStyle = 'rgba(80,140,220,0.12)';
        ctx.fill();

        // trunk crease
        ctx.beginPath();
        ctx.moveTo(cx - w * 0.36, top + h * 0.47);
        ctx.quadraticCurveTo(cx, top + h * 0.43, cx + w * 0.36, top + h * 0.47);
        ctx.strokeStyle = 'rgba(150,195,255,0.22)';
        ctx.lineWidth = Math.max(0.6, w * 0.016);
        ctx.stroke();
        ctx.restore();

        // taillights
        const lightW = w * 0.255;
        const lightH = w * 0.075;
        const ly = top + h * 0.49;
        ctx.save();
        ctx.shadowColor = 'rgba(255,40,58,0.95)';
        ctx.shadowBlur = w * 0.26;
        [-1, 1].forEach((side) => {
            const lx = side < 0 ? cx - w * 0.34 - lightW / 2 : cx + w * 0.34 - lightW / 2;
            const lg = ctx.createLinearGradient(lx, 0, lx + lightW, 0);
            lg.addColorStop(0, side < 0 ? '#ff2736' : '#ff5a66');
            lg.addColorStop(0.5, '#ff2433');
            lg.addColorStop(1, side < 0 ? '#ff5a66' : '#ff2736');
            roundRectPath(ctx, lx, ly, lightW, lightH, lightH * 0.45);
            ctx.fillStyle = lg;
            ctx.fill();
        });
        ctx.restore();
        [-1, 1].forEach((side) => {
            const lx = side < 0 ? cx - w * 0.34 - w * 0.105 : cx + w * 0.34 - w * 0.105;
            roundRectPath(ctx, lx, ly + lightH * 0.22, w * 0.21, lightH * 0.38, lightH * 0.19);
            ctx.fillStyle = 'rgba(255,190,195,0.80)';
            ctx.fill();
        });

        // bumper and diffuser
        const bump = ctx.createLinearGradient(0, top + h * 0.70, 0, bodyBottom);
        bump.addColorStop(0, 'rgba(4,7,12,0)');
        bump.addColorStop(1, 'rgba(2,4,8,0.85)');
        roundRectPath(ctx, cx - w * 0.35, top + h * 0.70, w * 0.70, h * 0.22, w * 0.06);
        ctx.fillStyle = bump;
        ctx.fill();

        // number plate
        roundRectPath(ctx, cx - w * 0.105, top + h * 0.635, w * 0.21, h * 0.095, w * 0.02);
        ctx.fillStyle = '#0b1018';
        ctx.fill();
        ctx.strokeStyle = 'rgba(150,190,235,0.35)';
        ctx.lineWidth = Math.max(0.5, w * 0.012);
        ctx.stroke();
        ctx.fillStyle = 'rgba(180,205,235,0.45)';
        ctx.fillRect(cx - w * 0.06, top + h * 0.675, w * 0.12, Math.max(0.8, h * 0.012));

        // mirrors
        [-1, 1].forEach((side) => {
            roundRectPath(ctx, cx + side * w * 0.43 - w * 0.055, top + h * 0.315, w * 0.11, h * 0.045, w * 0.02);
            ctx.fillStyle = '#0b1420';
            ctx.fill();
        });

        ctx.restore();
    }

    function drawHudOverlay(ctx, cfg, o) {
        const speed = Math.max(0, Math.round(o.speed || 0));
        const limit = o.limit == null ? 60 : Math.round(o.limit);
        const x = 158, y = 272, r = 27;

        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.shadowColor = 'rgba(231,34,46,0.80)';
        ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fillStyle = 'rgba(255,255,255,0.96)';
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.strokeStyle = '#e7222e';
        ctx.lineWidth = 7;
        ctx.stroke();
        ctx.fillStyle = '#0b0d12';
        ctx.font = '800 29px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(limit), x, y + 1);

        const sx = x + r + 22;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.shadowColor = 'rgba(120,180,255,0.60)';
        ctx.shadowBlur = 10;
        ctx.fillStyle = 'rgba(240,247,255,0.96)';
        ctx.font = '700 46px "Segoe UI", Arial, sans-serif';
        const str = String(speed);
        const tw = ctx.measureText(str).width;
        ctx.fillText(str, sx, y + 14);
        ctx.shadowBlur = 4;
        ctx.font = '600 15px "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = 'rgba(220,235,255,0.85)';
        ctx.fillText('km/h', sx + tw + 9, y + 14);
        ctx.restore();
    }

    function drawVignette(ctx, cfg) {
        const v = ctx.createRadialGradient(cfg.centerX, cfg.h * 0.58, cfg.h * 0.25, cfg.centerX, cfg.h * 0.58, cfg.w * 0.62);
        v.addColorStop(0, 'rgba(0,0,0,0)');
        v.addColorStop(0.72, 'rgba(0,0,0,0.10)');
        v.addColorStop(1, 'rgba(0,0,0,0.68)');
        ctx.fillStyle = v;
        ctx.fillRect(0, 0, cfg.w, cfg.h);
        const top = ctx.createLinearGradient(0, 0, 0, cfg.h * 0.26);
        top.addColorStop(0, 'rgba(0,0,0,0.45)');
        top.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = top;
        ctx.fillRect(0, 0, cfg.w, cfg.h * 0.26);
    }

    function drawDebug(ctx, cfg) {
        ctx.save();
        ctx.setLineDash([8, 6]);
        ctx.strokeStyle = 'rgba(120,200,255,0.70)';
        ctx.lineWidth = 2;
        ctx.strokeRect(cfg.x + 1, cfg.y + 1, cfg.viewW - 2, cfg.viewH - 2);
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(150,215,255,0.90)';
        ctx.font = '600 13px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(cfg.kind === 'hud' ? 'видимая зона HUD 560×280' : 'map 1088×480', cfg.x + 10, cfg.y + 8);
        ctx.restore();
    }

    function draw(ctx, kind, options) {
        const cfg = CONFIG[kind];
        if (!cfg) throw new Error('unknown kind: ' + kind);
        const o = Object.assign({
            speed: 0,
            steer: 0,
            phase: 0,
            hudOverlay: kind === 'hud',
            limit: 60,
            debug: false,
        }, options || {});

        ctx.save();
        ctx.clearRect(0, 0, cfg.w, cfg.h);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (cfg.kind === 'cluster') {
            drawClusterBackdrop(ctx, cfg);
            ctx.beginPath();
            ctx.rect(0, 0, cfg.w, cfg.h);
            ctx.clip();
        } else {
            // transparent outside the visible window, like the real HUD layer
            ctx.beginPath();
            ctx.rect(cfg.x, cfg.y, cfg.viewW, cfg.viewH);
            ctx.clip();
        }

        const curve = clamp(o.steer, -1, 1) * 0.90;
        const project = createProjector(cfg, curve);
        drawRoad(ctx, cfg, project);
        drawTransverse(ctx, cfg, project, ((o.phase % GRID) + GRID) % GRID);
        drawLongitudinal(ctx, cfg, project);
        drawCarIcon(ctx, cfg.centerX, cfg.egoY - (cfg.kind === 'hud' ? 2 : 3), cfg.carW);
        if (cfg.kind === 'hud' && o.hudOverlay) drawHudOverlay(ctx, cfg, o);
        if (cfg.kind === 'cluster') drawVignette(ctx, cfg);
        if (o.debug) drawDebug(ctx, cfg);

        ctx.restore();
    }

    return {
        CONFIG,
        LANE_W,
        GRID,
        createProjector,
        draw,
        drawCluster(ctx, opts) { return draw(ctx, 'cluster', opts); },
        drawHud(ctx, opts) { return draw(ctx, 'hud', opts); },
    };
});
