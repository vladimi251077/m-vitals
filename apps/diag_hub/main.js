'use strict';
/**
 * Pulse Diagnostics - спортивный диагностический пульт для BMW MGU (iDrive 7 / 8).
 * Интерфейс полностью на русском языке; шрифты кириллицы лежат в kit/runtime/fonts/cyrillic.json.
 *
 * Страницы: Обзор (индекс состояния и главные датчики), Ошибки (скан всех блоков и детали),
 * Датчики (живые значения и тренды), Системы (АКБ 12 В, температуры, шины, ТО), Динамика
 * (перегрузки, рыскание, руль).
 *
 * Безопасность: приложение только ЧИТАЕТ. Сигналы автомобиля подписываются через signals.watch
 * (без сеттеров); диагностические запросы идут через link.js, где разрешены только 0x22, OBD 0x01
 * и читающие подфункции 0x19. Путей для очистки/записи/кодирования/сброса нет, сети нет.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const U = require('./ui');
const M = require('./model');
const { Telemetry, HISTORY_IDS } = require('./telemetry');
const { FaultScanner } = require('./faults');
const EngineView = require('./engine_view');
const CarView = require('./car_view');
const DEMO = require('./demo');
const { ECU } = require('./kit/ecus');
const { withAlpha } = require('./kit/canvas');
const hex = M.hex;

const W = 1600, H = 520, X0 = 24, Y0 = 54, GAP = 14;
const PAGES = ['overview', 'faults', 'live', 'systems', 'drive'];
const TABS = ['Обзор', 'Ошибки', 'Датчики', 'Системы', 'Динамика'];
const T = U.T, LIME = U.LIME, MINT = U.MINT, AMBER = U.AMBER, CORAL = U.CORAL, BLUE = U.BLUE, IVORY = U.IVORY;
const MBLUE = U.MBLUE, MDBLUE = U.MDBLUE, MRED = U.MRED;

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const startT = Date.now();
        let page = Math.max(0, PAGES.indexOf(settings.get('page') || 'overview'));
        let visible = true, panicked = false;
        let demoActive = false;
        let selected = 0, faultPage = 0, lastScanAt = 0;
        let faultDetail = false, faultDescKey = '', faultDesc = null, faultDescBusy = false;
        let view = { faults: [], counts: { active: 0, pending: 0, stored: 0, history: 0, total: 0 }, silent: [], refused: [], units: 0 };
        let diff = null, gTrail = [], gPushAt = 0, lastH = G.BOTTOM - Y0;
        let volt = null, voltAt = 0, voltBusy = false, voltPick = 0, voltTimer = null;
        let fbBusy = false, fbTimer = null;
        const fb = { v: {}, t: {} };       // резервные значения, прочитанные по OBD/DID (только чтение)

        /* ---------- живые значения (реальные сигналы или демо-слой) ---------- */
        const demoState = { live: {}, t: {}, hist: {}, demo: true };
        HISTORY_IDS.forEach((k) => { demoState.hist[k] = []; });
        const demoSource = new DEMO.Demo();

        const telemetry = new Telemetry({ signals: ctx.signals, log, settings, onUpdate: () => {}, onCc: () => {}, onCbs: () => {} });
        telemetry.start().catch((e) => log.warn('telemetry start: ' + e.message));

        function demoLiveNow() {
            if (settings.get('demo') === 'on') return true;
            if (settings.get('demo') === 'off') return false;
            return !telemetry.realAt && Date.now() - startT > 4500;
        }
        function fbFresh(id, ms) { return !!fb.t[id] && Date.now() - fb.t[id] <= (ms || 8000); }
        function fbPut(id, v) { if (v === null || v === undefined || (typeof v === 'number' && !isFinite(v))) return; fb.v[id] = v; fb.t[id] = Date.now(); }
        function live(id) {
            if (demoActive) return demoState.live[id] === undefined ? null : demoState.live[id];
            const tt = (telemetry.t && telemetry.t[id]) || 0, ft = fb.t[id] || 0;
            if (ft > tt && fb.v[id] !== undefined) return fb.v[id];
            return telemetry.get(id);
        }
        function fresh(id, ms) {
            if (demoActive) return demoState.live[id] !== undefined && demoState.live[id] !== null;
            const lim = ms || 8000;
            return telemetry.fresh(id, lim) || fbFresh(id, lim);
        }
        function val(id, ms) { return fresh(id, ms) ? live(id) : null; }
        function hist(id) { return demoActive ? (demoState.hist[id] || []) : (telemetry.hist[id] || []); }
        function ccList() { return demoActive ? DEMO.CC_DEMO : telemetry.cc; }
        function cbsList() { return demoActive ? DEMO.CBS_DEMO : telemetry.cbs; }
        function units() { return M.displayUnits(settings.get('units') !== 'imperial'); }
        function convHist(h, fn) { return (h || []).map((p) => ({ t: p.t, v: fn(p.v) })); }
        function ecuName(addr) { return M.ECU_RU[addr] || ECU[addr] || ('Блок 0x' + hex(addr)); }
        function plural(n, one, few, many) { return M.plural(n, one, few, many); }
        function engineText(v) { return v === 'running' ? 'Работает' : v === 'starting' ? 'Запуск' : v === 'off' ? 'Заглушен' : '—'; }

        /* ---------- сканер ошибок ---------- */
        const scanner = new FaultScanner({
            signals: ctx.signals, log, settings, dataDir: ctx.dataDir,
            isDemo: () => settings.get('demo') === 'on',
            onUpdate: () => {},
        });
        function syncView() {
            view = scanner.collect();
            diff = scanner.diff();
            if (scanner.scan && scanner.scan.at !== lastScanAt) { lastScanAt = scanner.scan.at; selected = 0; faultPage = 0; faultDetail = false; faultDesc = null; faultDescKey = ''; }
            if (selected >= view.faults.length) selected = Math.max(0, view.faults.length - 1);
        }
        function setPage(i) {
            page = (i + PAGES.length) % PAGES.length;
            try { settings.set('page', PAGES[page], 'app'); } catch (e) { /* настройки только в памяти */ }
            if (page !== 1) faultDetail = false;
            if (page === 3) pollVolt();
            if ([0, 2, 3, 4].indexOf(page) >= 0) pollFallback();
            if (page === 1 && visible && !scanner.scan && !scanner.busy && settings.get('autoScan') !== false) startScan();
        }
        function startScan() {
            if (scanner.busy) return;
            page = 1; selected = 0; faultPage = 0; faultDetail = false; faultDesc = null; faultDescKey = '';
            scanner.context = null; scanner.contextKey = null;
            return scanner.runScan();
        }
        function readContextForSelected() {
            const f = view.faults[selected];
            if (!f) return null;
            return scanner.readContext(f.addr, f.code);
        }
        function openFaultDetail(idx) {
            const f = view.faults[idx];
            if (!f) return;
            selected = idx; faultDetail = true;
            scanner.context = null; scanner.contextKey = null;
            faultDescKey = f.addr + ':' + f.code;
            faultDesc = scanner.describe(f.addr, f.code);
            // локальное описание уже есть; уточняем SGBD-вариант блока и читаем снимок (только чтение)
            scanner.getVariant(f.addr).then(() => {
                if (faultDescKey !== f.addr + ':' + f.code) return;
                faultDesc = scanner.describe(f.addr, f.code);
                try { render(); } catch (e) { /* ignore */ }
            }).catch(() => {});
            scanner.readContext(f.addr, f.code).then(() => { try { render(); } catch (e) { /* ignore */ } }).catch(() => {});
            return render();
        }
        function moveFault(delta) {
            const n = view.faults.length;
            if (!n) return;
            const idx = (selected + delta + n) % n;
            faultPage = Math.floor(idx / faultPerPage());
            return openFaultDetail(idx);
        }
        function changeFaultPage(delta) {
            syncView();
            const per = faultPerPage();
            const pages = Math.max(1, Math.ceil(view.faults.length / per));
            if (pages <= 1) return false;
            const next = Math.max(0, Math.min(pages - 1, faultPage + delta));
            if (next === faultPage) return false;
            faultPage = next;
            return true;
        }

        /* ---------- вольтметр АКБ 12 В: OBD PID 42 и DID F442/402B/5853 (только чтение) ---------- */
        let obdOffUntil = 0;
        const VOLT_CANDS = [
            { kind: 'obd', ecu: 0x12, pid: 0x42, factor: 0.001 },
            { kind: 'did', ecu: 0x12, did: 0xF442, factor: 0.001 },
            { kind: 'did', ecu: 0x12, did: 0x402B, factor: 0.00025, offset: 6, at: 2 },
            { kind: 'did', ecu: 0x12, did: 0x5853, factor: 0.001 },
            { kind: 'did', ecu: 0x40, did: 0xF442, factor: 0.001 },
            { kind: 'did', ecu: 0x1A, did: 0xF442, factor: 0.001 },
            { kind: 'did', ecu: 0x18, did: 0xF442, factor: 0.001 },
            { kind: 'obd', ecu: 0x18, pid: 0x42, factor: 0.001 },
            { kind: 'did', ecu: 0x07, did: 0xF442, factor: 0.001 },
        ];
        function beValue(uds, at, bytes) {
            if (!uds || uds.length < at + bytes) return null;
            let n = 0;
            for (let i = 0; i < bytes; i++) n = n * 256 + uds[at + i];
            return n;
        }
        function obdData(uds, pid) {
            if (!uds || uds[0] !== 0x41 || uds[1] !== pid) return null;
            return uds.slice(2);
        }
        async function pollVolt() {
            if (voltBusy || panicked || !visible || page !== 3 || demoActive) return;
            if (settings.get('demo') === 'on') return;
            voltBusy = true;
            try {
                const link = await scanner.getLink();
                if (!link || !link.available || panicked || !visible || page !== 3) return;
                const order = VOLT_CANDS.map((c, i) => i);
                if (voltPick > 0 && order.indexOf(voltPick) > 0) { order.splice(order.indexOf(voltPick), 1); order.unshift(voltPick); }
                for (const i of order) {
                    if (panicked || !visible || page !== 3) return;
                    const c = VOLT_CANDS[i];
                    if (c.kind === 'obd' && Date.now() < obdOffUntil) continue;
                    link.wake(c.ecu);
                    const uds = c.kind === 'did' ? await link.read(c.ecu, c.did, 750) : await link.obd(c.ecu, c.pid, 750);
                    if (uds && uds[0] === 0x7F && uds[1] === 0x01 && [0x11, 0x12, 0x31].indexOf(uds[2]) >= 0) obdOffUntil = Date.now() + 60000;
                    if (!uds || uds[0] === 0x7F) continue;
                    const at = (c.kind === 'did' ? 3 : 2) + (c.at || 0);
                    const raw = beValue(uds, at, 2);
                    if (raw === null) continue;
                    const v = raw * c.factor + (c.offset || 0);
                    if (v >= 5 && v <= 18) {
                        volt = v; voltAt = Date.now(); voltPick = i;
                        log.info('12 V probe: ' + v.toFixed(2) + ' V from ' + (c.kind === 'did' ? 'DID ' + hex(c.did, 4) : 'OBD ' + hex(c.pid)) + ' @0x' + hex(c.ecu));
                        break;
                    }
                }
            } catch (e) { log.warn('12 V probe: ' + e.message); }
            finally { voltBusy = false; }
        }
        function scheduleVolt() {
            if (voltTimer) return;
            voltTimer = setInterval(() => { if (visible && page === 3 && !panicked) pollVolt(); }, 4000);
            if (voltTimer.unref) voltTimer.unref();
        }
        scheduleVolt();

        /* ---------- резервное чтение датчиков по OBD-II / DID, когда SOME/IP-сигналы не приходят ---------- */
        async function pollFallback() {
            if (fbBusy || panicked || !visible || demoActive || settings.get('demo') === 'on') return;
            if ([0, 2, 3, 4].indexOf(page) < 0) return;
            const need = (id, ms) => !telemetry.fresh(id, ms || 7000) && !fbFresh(id, ms || 7000);
            if (!need('rpm', 4000) && !need('speed', 4000) && !need('coolant', 10000) && !need('oil', 10000) && !need('pedal', 8000) &&
                !need('batteryPct', 15000) && !need('gearbox', 15000) && !need('boost', 8000) && !need('engineState', 8000)) return;
            fbBusy = true;
            try {
                const link = await scanner.getLink();
                if (!link || !link.available || panicked || !visible) return;
                const obd = async (pid) => {
                    if (Date.now() < obdOffUntil) return null;
                    link.wake(0x12);
                    const u = await link.obd(0x12, pid, 800);
                    if (u && u[0] === 0x7F && u[1] === 0x01 && [0x11, 0x12, 0x31].indexOf(u[2]) >= 0) obdOffUntil = Date.now() + 60000;
                    return u;
                };
                if (need('rpm', 4000) || need('speed', 4000) || need('engineState', 8000)) {
                    let u = await obd(0x0C), b = obdData(u, 0x0C);
                    if (b && b.length >= 2) {
                        const rpm = ((b[0] << 8) | b[1]) / 4;
                        fbPut('rpm', rpm);
                        if (!telemetry.fresh('engineState', 8000)) fbPut('engineState', rpm > 300 ? 'running' : 'off');
                    }
                    u = await obd(0x0D); b = obdData(u, 0x0D);
                    if (b && b.length >= 1) fbPut('speed', b[0]);
                }
                if (need('coolant', 10000)) { const b = obdData(await obd(0x05), 0x05); if (b && b.length >= 1) fbPut('coolant', b[0] - 40); }
                if (need('oil', 10000)) { const b = obdData(await obd(0x5C), 0x5C); if (b && b.length >= 1) fbPut('oil', b[0] - 40); }
                if (need('pedal', 8000)) { const b = obdData(await obd(0x49), 0x49); if (b && b.length >= 1) fbPut('pedal', Math.max(0, Math.min(100, b[0] * 100 / 255))); }
                if (need('boost', 8000) && Date.now() >= obdOffUntil) {
                    const bm = obdData(await obd(0x0B), 0x0B), bb = obdData(await obd(0x33), 0x33);
                    if (bm && bb && bm.length >= 1 && bb.length >= 1) { const v = (bm[0] - bb[0]) / 100; if (v >= -1 && v <= 3) fbPut('boost', v); }
                }
                if (need('batteryPct', 15000)) {
                    link.wake(0x12);
                    let u = await link.read(0x12, 0x56F0, 800), soc = null;
                    if (u && u[0] === 0x62 && u.length >= 4) { let x = u[3]; if (x > 127) x -= 256; if (x >= 1 && x <= 100) soc = x; }
                    if (soc === null) { u = await link.read(0x12, 0x40AD, 800); if (u && u[0] === 0x62 && u.length >= 4 && u[3] <= 100) soc = u[3]; }
                    if (soc !== null) fbPut('batteryPct', soc);
                }
                if (need('gearbox', 15000)) {
                    link.wake(0x18);
                    let u = await link.read(0x18, 0x6000, 800), t = null;
                    if (u && u[0] === 0x62 && u.length >= 4 && u[3] > 0 && u[3] < 255) { const x = u[3] - 40; if (x >= -40 && x <= 160) t = x; }
                    if (t === null) { u = await link.read(0x18, 0xDA12, 800); if (u && u[0] === 0x62 && u.length >= 4 && u[3] > 0 && u[3] < 255) { const x = u[3] - 48; if (x >= -40 && x <= 160) t = x; } }
                    if (t !== null) fbPut('gearbox', t);
                }
            } catch (e) { log.warn('fallback poll: ' + e.message); }
            finally { fbBusy = false; }
        }
        function scheduleFallback() {
            if (fbTimer) return;
            fbTimer = setInterval(() => { pollFallback(); }, 2500);
            if (fbTimer.unref) fbTimer.unref();
        }
        scheduleFallback();

        /* ---------- обработчики кнопок ---------- */
        ui.onClick('BTN_SCAN', () => startScan());
        ui.onClick('BTN_DETAIL', () => {
            if (page !== 1) { page = 1; faultDetail = false; return render(); }
            syncView();
            if (!faultDetail) { if (view.faults.length) return openFaultDetail(selected); return render(); }
            return readContextForSelected();
        });
        ui.onClick('BTN_PAGE', () => {
            syncView();
            if (page === 1) {
                if (faultDetail) return moveFault(1);
                if (changeFaultPage(1)) return render();
            }
            setPage(page + 1); return render();
        });
        ui.onClick('BTN_PREV', () => {
            syncView();
            if (page === 1) {
                if (faultDetail) return moveFault(-1);
                if (changeFaultPage(-1)) return render();
            }
            setPage(page - 1); return render();
        });
        ctx.onTab((i) => { setPage(i); return render(); });
        if (ctx.onScroll) ctx.onScroll((dy) => {
            if (page !== 1 || faultDetail) return false;
            if (!dy) return false;
            return changeFaultPage(dy > 0 ? 1 : -1);
        });
        ui.onVisible((name, on) => {
            if (name !== 'MAIN') return;
            visible = !!on;
            if (!visible) scanner.cancel();
            else if (page === 1 && !scanner.scan && !scanner.busy && settings.get('autoScan') !== false) startScan();
            else if (page === 3) pollVolt();
            if (visible) pollFallback();
        });
        if (ctx.onPanic) ctx.onPanic((on) => { panicked = !!on; if (on) scanner.cancel(); });

        /* ---------- вспомогательные ---------- */
        function tempColor(v, kind) {
            if (!U.isNum(v)) return T.dim;
            if (kind === 'coolant') return v > 115 ? CORAL : v > 105 ? AMBER : v < 55 ? BLUE : MINT;
            if (kind === 'oil') return v > 135 ? CORAL : v > 120 ? AMBER : v < 60 ? BLUE : AMBER;
            if (kind === 'gearbox') return v > 120 ? CORAL : v > 105 ? AMBER : v < 40 ? BLUE : MINT;
            return T.dim;
        }
        function batteryColor(v) { return !U.isNum(v) ? T.dim : v < 35 ? CORAL : v < 50 ? AMBER : MINT; }
        function faultPerPage() { return perPageFor(lastH); }
        function perPageFor(h) { return Math.max(4, Math.floor((h - 86 - 48) / 44)); }
        function fitLine(cv, s, size, width, font) {
            const o = font ? { font } : {};
            let str = String(s == null ? '' : s);
            if (cv.textWidth(str, size, o) <= width) return str;
            while (str.length > 4 && cv.textWidth(str + '...', size, o) > width) str = str.slice(0, -1);
            return str.trim() + '...';
        }
        function wrapLines(cv, s, size, width, maxLines, font) {
            const words = String(s || '').split(/\s+/), lines = [], opt = { font: font || 'label' };
            let line = '';
            for (const w of words) {
                const test = line ? line + ' ' + w : w;
                if (cv.textWidth(test, size, opt) <= width) line = test;
                else { if (line) lines.push(line); line = w; if (lines.length >= maxLines) break; }
            }
            if (line && lines.length < maxLines) lines.push(line);
            return lines;
        }
        function metricTile(cv, x, y, w, h, m) {
            const p = U.card(cv, x, y, w, h, { accent: m.color, r: 9 });
            U.label(cv, m.label, p.x, y + 32, T.dim, 12, 'left', 1.05);
            const vc = (!m.color || m.color === MBLUE || m.color === MINT) ? IVORY : m.color;
            let vw;
            if (m.text != null) vw = cv.text(m.text, p.x, y + 80, 32, vc, { font: 'bold' });
            else vw = cv.text(U.formatNumber(m.value, m.decimals || 0), p.x, y + 82, 46, m.value == null ? T.dim : vc, { font: 'num' });
            if (m.unit) cv.text(m.unit, p.x + vw + 6, y + 82, 16, T.dim, { font: 'bold', spacing: 0.2 });
            if (m.hist) U.sparkline(cv, m.hist, p.x, y + 92, p.w, 12, m.color || LIME, { windowMs: m.windowMs || 120000, fillA: 0.1, width: 2 });
            else if (m.sub) cv.text(fitLine(cv, m.sub, 12, p.w), p.x, y + 100, 12, m.subColor || T.dim);
        }

        /* ================= ОБЗОР ================= */
        function drawOverview(cv, h) {
            const bottom = Y0 + h, U1 = units();
            const health = M.healthScore({
                counts: view.counts, scanDone: !!scanner.scan, checkControl: ccList(),
                batteryPct: val('batteryPct', 15000), coolantC: val('coolant', 15000), serviceItems: cbsList(),
            });

            /* левая карточка */
            const lw = 296, lh = h, ly = Y0, lx = X0;
            const p = U.card(cv, lx, ly, lw, lh, { accent: 'M', r: 8 });
            U.mStripes(cv, p.x, ly + 30, 1.25);
            cv.text('PULSE', p.x + 42, ly + 59, 31, IVORY, { font: 'bold', spacing: 1.6 });
            U.label(cv, 'Диагностика', p.x, ly + 83, T.dim, 10, 'left', 1.6);
            cv.line(p.x, ly + 102, p.right, ly + 102, 1, withAlpha(T.panelEdge, 0.9));
            const cx = lx + lw / 2, cy = ly + 198, r = 60;
            U.ring(cv, cx, cy, r, 7, health.score == null ? 0 : health.score / 100, U.toneColor(health.tone), { a0: -135, span: 270, ticks: 18 });
            U.label(cv, 'Состояние', cx, cy - 22, T.dim, 9, 'center', 0.9);
            cv.text(health.score == null ? '--' : String(health.score), cx, cy + 19, 42, health.score == null ? T.dim : IVORY, { font: 'num', align: 'center' });
            U.label(cv, health.band, cx, cy + 98, U.toneColor(health.tone), 13, 'center', 1.4);
            const reason = health.reasons[0] || (scanner.scan ? 'Проблем не найдено' : 'Запустите скан ошибок');
            cv.text(fitLine(cv, reason, 13, p.w), cx, cy + 121, 13, T.dim, { align: 'center' });
            U.pill(cv, cx - 74, ly + 334, 148, 24, 'Только чтение', MBLUE, { size: 10 });
            cv.text('Скан: ' + (scanner.scan ? M.agoText(scanner.scan.at) : 'не выполнялся'), cx, ly + 384, 13, T.dim, { align: 'center' });
            U.button(cv, p.x, ly + lh - 60, p.w, 46, scanner.busy ? (scanner.phase === 'connecting' ? 'Подключение...' : 'Сканирование...') : 'Сканировать ошибки', startScan, { key: 'ov-scan', primary: true, color: MBLUE, disabled: scanner.busy });

            /* правая область */
            const rx = X0 + lw + GAP, rw = W - X0 - rx;
            const gap = 12, tw = Math.floor((rw - 4 * gap) / 5);
            const faultText = scanner.scan ? String(view.counts.total) : '--';
            const tl = [
                { label: 'ОЖ двигателя', value: val('coolant', 15000) == null ? null : U1.temp(val('coolant', 15000)), unit: U1.tempU, hist: convHist(hist('coolant'), U1.temp), color: tempColor(live('coolant'), 'coolant') },
                { label: 'АКБ 12 В', value: val('batteryPct', 15000), unit: '%', hist: hist('batteryPct'), color: batteryColor(live('batteryPct')) },
                { label: 'Запас хода', value: val('range', 20000) == null ? null : U1.dist(val('range', 20000)), unit: U1.distU, color: IVORY },
                { label: 'Скорость', value: val('speed', 5000) == null ? null : U1.speed(val('speed', 5000)), unit: U1.speedU, hist: convHist(hist('speed'), U1.speed), color: IVORY },
                { label: 'Память ошибок', text: faultText, unit: scanner.scan ? plural(view.counts.total, 'ошибка', 'ошибки', 'ошибок') : '', color: view.counts.active ? CORAL : view.counts.pending || view.counts.stored ? AMBER : scanner.scan ? MINT : T.dim, sub: scanner.scan ? ('активных ' + view.counts.active + ' · в памяти ' + view.counts.stored) : 'ещё не сканировалось', subColor: view.counts.active ? CORAL : T.dim },
            ];
            tl.forEach((m, i) => metricTile(cv, rx + i * (tw + gap), Y0, tw, 110, m));

            const midY = Y0 + 110 + GAP, midH = 214;
            const chartW = Math.floor(rw * 0.65), attX = rx + chartW + GAP, attW = rw - chartW - GAP;
            const pc = U.card(cv, rx, midY, chartW, midH, { accent: 'M', r: 8 });
            U.cardTitle(cv, pc.x, midY + 30, 'Пульс авто', { accent: 'M' });
            const spTxt = 'СКОРОСТЬ', rpmTxt = 'ОБОРОТЫ';
            const spW = cv.textWidth(spTxt, 12, { font: 'bold', spacing: 0.6 });
            const rpmR = pc.right - spW - 26, rpmW = cv.textWidth(rpmTxt, 12, { font: 'bold', spacing: 0.6 });
            cv.line(pc.right - spW - 22, midY + 26, pc.right, midY + 26, 2, MRED);
            cv.text(spTxt, pc.right, midY + 48, 12, T.dim, { font: 'bold', align: 'right', spacing: 0.6 });
            cv.line(rpmR - rpmW - 22, midY + 26, rpmR, midY + 26, 2, MBLUE);
            cv.text(rpmTxt, rpmR, midY + 48, 12, T.dim, { font: 'bold', align: 'right', spacing: 0.6 });
            U.multiChart(cv, pc.x, midY + 62, pc.w, midH - 62 - 34, [
                { hist: hist('rpm'), color: MBLUE, min: 0, max: 8000, fillA: 0.07, width: 2.2 },
                { hist: convHist(hist('speed'), U1.speed), color: MRED, min: 0, max: 220, fill: false, width: 1.8 },
            ], { windowMs: 120000, rows: 3, cols: 8, empty: 'Ожидание данных...' });
            cv.text('ОБОРОТЫ ' + U.formatNumber(val('rpm', 4000), 0), pc.x, midY + midH - 18, 12, T.dim);
            cv.text('СКОРОСТЬ ' + U.formatNumber(val('speed', 4000) == null ? null : U1.speed(val('speed', 4000)), 0) + ' ' + U1.speedU, pc.x + 128, midY + midH - 18, 12, T.dim);
            cv.text('последние 2 минуты', pc.right, midY + midH - 18, 12, T.dim, { align: 'right' });

            const ac = U.card(cv, attX, midY, attW, midH, { accent: AMBER, r: 8 });
            U.cardTitle(cv, ac.x, midY + 30, 'Внимание', { accent: AMBER });
            const alerts = [];
            if (scanner.busy) alerts.push({ t: scanner.message || 'Сканирование памяти ошибок...', c: AMBER });
            else if (view.counts.active) alerts.push({ t: view.counts.active + ' ' + plural(view.counts.active, 'активная ошибка', 'активные ошибки', 'активных ошибок'), c: CORAL });
            if (view.counts.pending) alerts.push({ t: view.counts.pending + ' ' + plural(view.counts.pending, 'ожидает', 'ожидают', 'ожидают') + ' подтверждения', c: AMBER });
            if (view.counts.stored) alerts.push({ t: view.counts.stored + ' ' + plural(view.counts.stored, 'сохранённая ошибка', 'сохранённые ошибки', 'сохранённых ошибок'), c: AMBER });
            const cc = ccList();
            if (cc.length) alerts.push({ t: cc.length + ' ' + plural(cc.length, 'сообщение', 'сообщения', 'сообщений') + ' Check Control' + (cc[0] && cc[0].name ? ': ' + cc[0].name : ''), c: AMBER });
            const cbs = cbsList();
            cbs.forEach((s) => { if (s.colour === 1 && alerts.length < 6) alerts.push({ t: s.name + ': пора', c: CORAL }); else if (s.colour === 2 && alerts.length < 6) alerts.push({ t: s.name + ': скоро', c: AMBER }); });
            const batt = val('batteryPct', 15000);
            if (U.isNum(batt) && batt < 40 && alerts.length < 6) alerts.push({ t: 'Заряд АКБ 12 В: ' + Math.round(batt) + ' %', c: AMBER });
            const cool = val('coolant', 15000);
            if (U.isNum(cool) && cool > 115 && alerts.length < 6) alerts.push({ t: 'ОЖ перегрета: ' + Math.round(U1.temp(cool)) + ' ' + U1.tempU, c: CORAL });
            if (!scanner.scan && !scanner.busy) alerts.push({ t: 'Память ошибок ещё не прочитана', c: BLUE });
            if (!alerts.length) {
                U.ring(cv, ac.x + 16, midY + 86, 15, 4, 1, MBLUE, { a0: 0, span: 360 });
                cv.polyline([[ac.x + 9, midY + 86], [ac.x + 14, midY + 91], [ac.x + 24, midY + 79]], 2.6, MBLUE);
                cv.text(scanner.scan ? 'Всё чисто' : 'Ожидание данных', ac.x + 44, midY + 93, 22, IVORY, { font: 'bold' });
                cv.text(scanner.scan ? 'Последний скан не выявил проблем.' : 'Запустите скан или дождитесь сигналов авто.', ac.x, midY + 130, 13, T.dim);
            } else {
                alerts.slice(0, 4).forEach((a, i) => {
                    const yy = midY + 68 + i * 36;
                    cv.roundRect(ac.x, yy - 12, 3, 13, 1.5, a.c);
                    cv.text(fitLine(cv, a.t, 15, ac.w - 16), ac.x + 12, yy, 15, IVORY);
                    if (i < 3) cv.line(ac.x + 12, yy + 10, ac.right, yy + 10, 1, withAlpha(T.panelEdge, 0.55));
                });
                if (alerts.length > 4) cv.text('+' + (alerts.length - 4) + ' ещё', ac.right, midY + midH - 16, 12, T.dim, { align: 'right' });
            }

            /* нижняя полоса систем */
            const by = midY + midH + GAP, bh = Math.max(70, bottom - by), cw = Math.floor((rw - 3 * gap) / 4);
            const engRaw = val('engineState', 15000);
            const eng = engineText(engRaw);
            const engC = engRaw === 'running' ? MINT : engRaw === 'starting' ? AMBER : T.dim;
            const due = cbs.find((s) => s.colour === 1) || cbs.find((s) => s.colour === 2) || null;
            const oilLvl = val('oilLevel', 30000);
            const chips = [
                { label: 'Двигатель', value: eng, color: engC, sub: oilLvl ? 'Масло: ' + oilLvl : 'Уровень масла: —' },
                { label: 'Передача', value: val('gear', 15000) || '—', color: IVORY, sub: 'Селектор' },
                { label: 'Check Control', value: String(cc.length), color: cc.length ? AMBER : MINT, sub: cc.length ? cc[0].name : 'Нет сообщений' },
                { label: 'Ближайшее ТО', value: due ? due.name : (cbs.length ? 'ОК' : '—'), color: due ? (due.colour === 1 ? CORAL : AMBER) : MINT, sub: due ? [due.way, due.date].filter(Boolean).join(' · ') : (cbs.length ? 'Срочных работ нет' : 'Нет данных') },
            ];
            chips.forEach((c, i) => {
                const x = rx + i * (cw + gap), cp = U.card(cv, x, by, cw, bh, { r: 9 });
                U.label(cv, c.label, cp.x, by + 28, T.dim, 11, 'left', 1.05);
                cv.text(fitLine(cv, c.value, 25, cp.w, 'bold'), cp.x, by + 63, 25, c.color, { font: 'bold' });
                if (bh > 80) cv.text(fitLine(cv, c.sub, 12, cp.w), cp.x, by + 84, 12, T.dim);
            });
        }

        /* ================= ОШИБКИ ================= */
        function drawFaults(cv, h) {
            const per = perPageFor(h);
            const all = view.faults, total = all.length;
            const listPages = Math.max(1, Math.ceil(total / per));
            if (faultPage >= listPages) faultPage = 0;
            if (faultDetail && all[selected]) { drawFaultDetail(cv, h); return; }
            faultDetail = false;

            /* левая сводка */
            const lx = X0, lw = 330, p = U.card(cv, lx, Y0, lw, h, { accent: 'M', r: 8 });
            U.cardTitle(cv, p.x, Y0 + 32, 'Память ошибок', { accent: 'M' });
            cv.text(scanner.scan ? String(view.counts.total) : '--', p.x, Y0 + 108, 76, scanner.scan ? (view.counts.active ? CORAL : total ? IVORY : MBLUE) : T.dim, { font: 'num' });
            const foundLabel = !scanner.scan ? 'НЕТ ДАННЫХ' : total === 0 ? 'ОШИБОК НЕТ' : total === 1 ? 'НАЙДЕНА 1 ОШИБКА' : 'НАЙДЕНО ОШИБОК: ' + total;
            U.label(cv, foundLabel, p.x, Y0 + 132, T.dim, 12, 'left', 1.15);
            const rows = [['Активные', view.counts.active, CORAL], ['Ожидают', view.counts.pending, AMBER], ['Сохранённые', view.counts.stored, MBLUE], ['История', view.counts.history, T.dim]];
            rows.forEach((rw, i) => {
                const yy = Y0 + 160 + i * 25;
                cv.roundRect(p.x, yy - 12, 3, 13, 1.5, rw[2]);
                cv.text(rw[0], p.x + 14, yy, 15, IVORY);
                const bw = 100, bx = p.right - 96;
                cv.roundRect(bx, yy - 9, bw, 4, 2, withAlpha(T.track, 0.98));
                if (rw[1] > 0) cv.roundRect(bx, yy - 9, Math.max(4, Math.min(1, rw[1] / Math.max(1, view.counts.total || 1)) * bw), 4, 2, rw[2]);
                cv.text(String(rw[1]), p.right, yy, 16, rw[1] ? rw[2] : T.dim, { font: 'num', align: 'right' });
            });
            cv.line(p.x, Y0 + 258, p.right, Y0 + 258, 1, withAlpha(T.panelEdge, 0.8));
            const msg = scanner.busy ? (scanner.message || 'Сканирование...') : (scanner.message || (scanner.scan ? 'Последний скан: ' + M.agoText(scanner.scan.at) : 'Откройте вкладку «Ошибки» или нажмите «Сканировать ошибки».'));
            wrapLines(cv, msg, 14, p.w, 3).forEach((l, i) => cv.text(l, p.x, Y0 + 282 + i * 18, 14, T.dim));
            const scope = settings.get('scope') === 'all' ? 'с учётом истории' : 'текущие ошибки';
            cv.text('Область: ' + scope, p.x, Y0 + 340, 13, T.dim);
            cv.text('Ответило блоков: ' + (scanner.scan ? scanner.answering() : '—'), p.x, Y0 + 358, 13, T.dim);
            U.label(cv, 'Только чтение · сброс недоступен', p.x, Y0 + 380, MBLUE, 10, 'left', 0.8);
            U.button(cv, p.x, Y0 + h - 60, p.w, 46, scanner.busy ? (scanner.phase === 'connecting' ? 'Подключение...' : 'Сканирование...') : 'Сканировать ошибки', startScan, { key: 'flt-scan', primary: true, color: MBLUE, disabled: scanner.busy });

            /* список */
            const listX = lx + lw + GAP, listW = 804, lp = U.card(cv, listX, Y0, listW, h, { accent: 'M', r: 8 });
            U.cardTitle(cv, lp.x, Y0 + 32, 'Коды ошибок', { accent: 'M' });
            cv.text('Стр. ' + (faultPage + 1) + ' из ' + listPages + ' · всего ' + total, lp.right, Y0 + 32, 13, T.dim, { align: 'right' });
            const hx = lp.x, hw = lp.w;
            U.label(cv, 'Код', hx + 22, Y0 + 68, T.dim, 11, 'left', 1);
            U.label(cv, 'Блок', hx + 152, Y0 + 68, T.dim, 11, 'left', 1);
            U.label(cv, 'Статус', hx + 494, Y0 + 68, T.dim, 11, 'left', 1);
            U.label(cv, 'Новое', hx + hw - 12, Y0 + 68, T.dim, 11, 'right', 1);
            cv.line(hx, Y0 + 80, hx + hw, Y0 + 80, 1, withAlpha(T.panelEdge, 0.8));
            const rowStart = Y0 + 88, rowH = 44;
            if (!total) {
                const cy = rowStart + 120;
                if (!scanner.scan) {
                    U.ring(cv, hx + hw / 2, cy - 14, 24, 4, 0, MBLUE, { a0: 0, span: 360, ticks: 12 });
                    cv.text('Ожидание сканирования', hx + hw / 2, cy + 46, 24, IVORY, { font: 'bold', align: 'center' });
                    cv.text('Нажмите «Сканировать ошибки», чтобы опросить все блоки (только чтение).', hx + hw / 2, cy + 74, 14, T.dim, { align: 'center' });
                } else if (scanner.answering() === 0) {
                    cv.text('Ни один блок не ответил', hx + hw / 2, cy + 30, 25, AMBER, { font: 'bold', align: 'center' });
                    cv.text('Включите зажигание и повторите сканирование.', hx + hw / 2, cy + 60, 14, T.dim, { align: 'center' });
                } else {
                    U.ring(cv, hx + hw / 2, cy - 8, 26, 4, 1, MBLUE, { a0: 0, span: 360 });
                    cv.polyline([[hx + hw / 2 - 12, cy - 8], [hx + hw / 2 - 3, cy + 1], [hx + hw / 2 + 13, cy - 17]], 3, MBLUE);
                    cv.text('Ошибок нет', hx + hw / 2, cy + 54, 26, IVORY, { font: 'bold', align: 'center' });
                    cv.text('Ответило блоков: ' + scanner.answering() + ' · память ошибок чиста', hx + hw / 2, cy + 82, 14, T.dim, { align: 'center' });
                }
            } else {
                for (let r = 0; r < per; r++) {
                    const idx = faultPage * per + r;
                    if (idx >= total) break;
                    const f = all[idx], yy = rowStart + r * rowH, on = idx === selected;
                    const sevC = f.sev === 'crit' ? CORAL : f.sev === 'warn' ? AMBER : T.dim;
                    if (on) { cv.roundRect(hx - 4, yy, hw + 8, rowH - 4, 4, withAlpha(MBLUE, 0.12)); cv.roundRect(hx - 4, yy + 2, 3, rowH - 8, 1.5, MBLUE); }
                    cv.roundRect(hx + 5, yy + 10, 3, 23, 1.5, sevC);
                    cv.text(f.code, hx + 20, yy + 27, 22, IVORY, { font: 'bold' });
                    cv.text(fitLine(cv, ecuName(f.addr), 17, 318), hx + 152, yy + 24, 17, IVORY);
                    cv.text('0x' + hex(f.addr), hx + 152, yy + 38, 10, T.dim, { font: 'bold' });
                    U.pill(cv, hx + 494, yy + 9, U.pillWidth(cv, f.label, 11), 24, f.label, sevC, { size: 11 });
                    let tag = '—', tc = T.dim;
                    if (diff && diff.fresh.has(f.addr + ':' + f.code)) { tag = 'НОВОЕ'; tc = MBLUE; }
                    cv.text(tag, hx + hw - 12, yy + 26, 11, tc, { font: 'bold', align: 'right', spacing: 0.6 });
                    if (r < per - 1) cv.line(hx + 20, yy + rowH - 3, hx + hw, yy + rowH - 3, 1, withAlpha(T.panelEdge, 0.45));
                    if (cv.own && cv.target) cv.target(hx, yy, hw, rowH - 4, () => openFaultDetail(idx), 'fault-' + idx, 7);
                }
            }
            if (listPages > 1) {
                const fy = Y0 + h - 46, bw = 116, bh = 30;
                U.button(cv, hx, fy, bw, bh, '< Назад', () => { if (changeFaultPage(-1)) return render(); }, { key: 'fault-prev', color: MBLUE, disabled: faultPage <= 0, size: 13 });
                U.button(cv, hx + hw - bw, fy, bw, bh, 'Вперёд >', () => { if (changeFaultPage(1)) return render(); }, { key: 'fault-next', color: MBLUE, disabled: faultPage >= listPages - 1, size: 13 });
                cv.text('Стр. ' + (faultPage + 1) + ' из ' + listPages, hx + hw / 2, fy + 20, 13, T.dim, { align: 'center' });
                const viewH = per * rowH, barH = Math.max(24, Math.round(viewH * per / Math.max(total, per)));
                const barY = rowStart + Math.round((viewH - barH) * faultPage / Math.max(1, listPages - 1));
                if (cv.scroll !== undefined) cv.scroll = { y: rowStart, bar: { x: lp.right - 4, y: barY, w: 4, h: barH } };
            } else {
                cv.text(total ? 'Нажмите на ошибку — откроется полное описание и что она делает' : 'Листать нечего', hx, Y0 + h - 16, 12, T.dim);
            }

            /* краткая карточка справа (полное описание открывается нажатием на строку) */
            const dx = listX + listW + GAP, dw = W - X0 - dx, dp = U.card(cv, dx, Y0, dw, h, { accent: CORAL, r: 8 });
            U.cardTitle(cv, dp.x, Y0 + 32, 'Кратко об ошибке', { accent: CORAL });
            const f = all[selected];
            if (!f) {
                cv.text('Выберите ошибку', dp.x, Y0 + 110, 24, IVORY, { font: 'bold' });
                const lines = ['Запустите сканирование, чтобы получить коды ошибок всех блоков.', 'Нажмите на строку списка — откроется полное описание ошибки и её влияние.'];
                let ly = Y0 + 146;
                lines.forEach((l) => { wrapLines(cv, l, 14, dp.w, 3).forEach((x) => { cv.text(x, dp.x, ly, 14, T.dim); ly += 20; }); ly += 8; });
                U.label(cv, 'Только чтение · без записи и сброса', dp.x, Y0 + h - 22, MBLUE, 10, 'left', 0.8);
                return;
            }
            cv.text(f.code, dp.x, Y0 + 88, 40, IVORY, { font: 'bold' });
            cv.text(fitLine(cv, ecuName(f.addr), 18, dp.w - 10), dp.x, Y0 + 116, 18, IVORY, { font: 'bold' });
            cv.text('Адрес блока: 0x' + hex(f.addr), dp.x, Y0 + 138, 13, T.dim);
            const sc = f.sev === 'crit' ? CORAL : f.sev === 'warn' ? AMBER : T.dim;
            U.pill(cv, dp.x, Y0 + 152, U.pillWidth(cv, f.label, 12), 24, f.label, sc, { size: 12 });
            cv.text('Байт статуса 0x' + hex(f.status) + ' · бит: ' + statusBitsOn(f.status) + '/8', dp.right, Y0 + 169, 11, T.dim, { align: 'right' });
            cv.line(dp.x, Y0 + 188, dp.right, Y0 + 188, 1, withAlpha(T.panelEdge, 0.8));
            const key = f.addr + ':' + f.code;
            const d = (faultDescKey === key && faultDesc) ? faultDesc : scanner.describe(f.addr, f.code);
            U.label(cv, 'Описание', dp.x, Y0 + 214, T.dim, 10, 'left', 0.9);
            const dtxt = d.text ? ((d.possible ? 'Возможное описание: ' : '') + d.text) : 'Описание в локальной базе не найдено — нажмите, чтобы открыть карточку ошибки.';
            let ly = Y0 + 238;
            wrapLines(cv, dtxt, 15, dp.w, 3, 'bold').forEach((l) => { cv.text(l, dp.x, ly, 15, d.possible ? AMBER : IVORY, { font: 'bold' }); ly += 20; });
            U.label(cv, 'Что это значит', dp.x, Y0 + 326, T.dim, 10, 'left', 0.9);
            let ly2 = Y0 + 348;
            wrapLines(cv, d.what, 13, dp.w, 3).forEach((l) => { cv.text(l, dp.x, ly2, 13, T.dim); ly2 += 17; });
            U.button(cv, dp.x, Y0 + h - 52, dp.w, 36, 'Открыть полное описание', () => openFaultDetail(selected), { key: 'open-detail', primary: true, color: MBLUE, size: 13 });
        }
        function statusBitsOn(b) { let n = 0; for (let i = 0; i < 8; i++) if (b & (1 << i)) n++; return n; }
        function statusMeaning(f) {
            if (f.key === 'active') return 'Ошибка активна сейчас: неисправность присутствует в текущей поездке.';
            if (f.key === 'pending') return 'Ошибка ожидает подтверждения: сбой был зафиксирован, но ещё не подтверждён.';
            if (f.key === 'stored') return 'Ошибка сохранена в памяти блока как подтверждённая.';
            return 'Ошибка в истории: сейчас не активна, но осталась в памяти блока.';
        }

        /** Полная карточка ошибки: описание из локальной базы, что это значит, что проверить, биты статуса и снимок. */
        function drawFaultDetail(cv, h) {
            const all = view.faults, f = all[selected];
            if (!f) { faultDetail = false; return; }
            const bottom = G.pageBottom(cv);
            const sc = f.sev === 'crit' ? CORAL : f.sev === 'warn' ? AMBER : T.dim;
            const cw = cv.textWidth(f.code, 40, { font: 'bold' });
            /* верхняя строка */
            U.button(cv, 44, 62, 168, 34, '< К списку', () => { faultDetail = false; return render(); }, { key: 'fault-back', color: MBLUE, size: 13 });
            cv.text(f.code, 232, 96, 40, IVORY, { font: 'bold' });
            const ux = 232 + cw + 22;
            cv.text(fitLine(cv, ecuName(f.addr), 20, 560, 'bold'), ux, 90, 20, IVORY, { font: 'bold' });
            cv.text('Адрес блока: 0x' + hex(f.addr) + ' · ошибка ' + (selected + 1) + ' из ' + all.length, ux, 110, 12, T.dim);
            U.button(cv, 1262, 62, 118, 34, '< Пред.', () => moveFault(-1), { key: 'fault-prev-d', color: MBLUE, size: 13 });
            U.button(cv, 1390, 62, 150, 34, 'След. >', () => moveFault(1), { key: 'fault-next-d', color: MBLUE, size: 13 });

            const top = 128, ch = bottom - top - 8;
            const key = f.addr + ':' + f.code;
            const d = (faultDescKey === key && faultDesc) ? faultDesc : scanner.describe(f.addr, f.code);

            /* левая карточка: описание и пояснение */
            const lw = 980, lp = U.card(cv, X0, top, lw, ch, { accent: 'M', r: 8 });
            U.cardTitle(cv, lp.x, top + 30, 'Описание ошибки', { accent: 'M' });
            U.pill(cv, lp.right - U.pillWidth(cv, f.label, 12) - 210, top + 14, U.pillWidth(cv, f.label, 12), 24, f.label, sc, { size: 12 });
            cv.text('Байт статуса 0x' + hex(f.status) + ' · бит: ' + statusBitsOn(f.status) + '/8', lp.right, top + 31, 11, T.dim, { align: 'right' });
            let y = top + 66;
            const descText = d.text ? ((d.possible ? 'Возможное описание: ' : '') + d.text) : 'Описание для этого кода в локальной базе не найдено. Ниже приведены биты статуса ISO 14229 и общие рекомендации.';
            const dLines = wrapLines(cv, descText, 18, lp.w, 3, 'bold');
            dLines.forEach((l) => { cv.text(l, lp.x, y, 18, d.possible ? AMBER : IVORY, { font: 'bold' }); y += 24; });
            y += 8;
            cv.line(lp.x, y - 10, lp.right, y - 10, 1, withAlpha(T.panelEdge, 0.8));
            U.label(cv, 'Что это значит и на что влияет', lp.x, y + 12, MBLUE, 11, 'left', 1.0); y += 34;
            const wLines = wrapLines(cv, d.what, 15, lp.w, 6);
            wLines.forEach((l) => { cv.text(l, lp.x, y, 15, IVORY); y += 19; });
            y += 10;
            cv.line(lp.x, y - 8, lp.right, y - 8, 1, withAlpha(T.panelEdge, 0.8));
            U.label(cv, 'Что проверить', lp.x, y + 12, AMBER, 11, 'left', 1.0); y += 32;
            const cLines = wrapLines(cv, d.check, 15, lp.w, Math.max(2, Math.floor((lp.bottom - 24 - y) / 19)));
            cLines.forEach((l) => { cv.text(l, lp.x, y, 15, T.dim); y += 19; });
            const src = 'Источник: локальная база DTC (idrive7-apps)' + (d.variant ? ' · блок ' + d.variant : '') + ' · приложение только читает данные и не выполняет сброс/ремонт.';
            cv.text(fitLine(cv, src, 10, lp.w), lp.x, lp.bottom, 10, T.dim);

            /* правая карточка: статус, биты, снимок */
            const rx = X0 + lw + GAP, rw = W - X0 - rx, rp = U.card(cv, rx, top, rw, ch, { accent: CORAL, r: 8 });
            U.cardTitle(cv, rp.x, top + 30, 'Статус и данные', { accent: CORAL });
            let ry = top + 58;
            wrapLines(cv, statusMeaning(f), 13, rp.w, 2).forEach((l) => { cv.text(l, rp.x, ry, 13, f.key === 'active' ? CORAL : (f.key === 'pending' ? AMBER : T.dim)); ry += 18; });
            ry += 8;
            const bits = M.statusBits(f.status), colW = Math.floor((rp.w - 14) / 2);
            bits.forEach((b, i) => {
                const bx = rp.x + (i % 2) * (colW + 14), by = ry + Math.floor(i / 2) * 22;
                cv.circle(bx + 3, by - 4, b.on ? 3.2 : 2.4, b.on ? sc : withAlpha(T.track, 0.98));
                cv.text(fitLine(cv, b.name, 13, colW - 16), bx + 12, by, 13, b.on ? IVORY : T.dim);
            });
            ry += 4 * 22 + 12;
            cv.line(rp.x, ry, rp.right, ry, 1, withAlpha(T.panelEdge, 0.8));
            ry += 24;
            U.label(cv, 'Снимок и расширенные данные', rp.x, ry, T.dim, 10, 'left', 0.9);
            cv.text('Только чтение', rp.right, ry, 10, MBLUE, { align: 'right' });
            ry += 22;
            const cx2 = scanner.context && scanner.contextKey === key ? scanner.context : null;
            const btnY = rp.bottom - 36;
            if (cx2 && cx2.loading) cv.text('Чтение снимка...', rp.x, ry, 14, AMBER);
            else if (cx2 && cx2.error) cv.text('Не удалось прочитать снимок (блок не ответил).', rp.x, ry, 13, CORAL);
            else if (cx2) {
                const lines = [];
                if (!cx2.ids) lines.push(cx2.refused && cx2.refused.snapshots != null ? 'Список снимков отклонён (NRC 0x' + hex(cx2.refused.snapshots) + ')' : 'Блок не отдал список снимков');
                else if (!cx2.snapshots.length) lines.push('Снимки блоком не сохранены');
                (cx2.snapshots || []).slice(0, 3).forEach((s) => lines.push('Снимок ' + s.record + ' · DID ' + hex(s.did || 0, 4) + ' · ' + fitLine(cv, M.bytesHex(s.data), 12, rp.w - 158)));
                if (cx2.extended) lines.push('Расш. · ' + fitLine(cv, M.bytesHex(cx2.extended.data), 12, rp.w - 56));
                if (!lines.length) lines.push('Данных снимка нет');
                lines.slice(0, 5).forEach((l, i) => cv.text(l, rp.x, ry + i * 17, 12, i === 0 ? (cx2.demo ? AMBER : IVORY) : T.dim));
            } else {
                cv.text('Снимок ещё не прочитан.', rp.x, ry, 13, T.dim);
                cv.text('Нажмите кнопку ниже — блок отдаст записи (19 03/04/06).', rp.x, ry + 19, 13, T.dim);
            }
            U.button(cv, rp.x, btnY, rp.w, 34, (cx2 && cx2.loading) ? 'Чтение...' : 'Прочитать снимок', () => { scanner.context = null; scanner.contextKey = null; return scanner.readContext(f.addr, f.code); }, { key: 'ctx-read', color: MBLUE, disabled: !!(cx2 && cx2.loading), size: 13 });
        }

        /* ================= ДАТЧИКИ ================= */
        function drawLive(cv, h) {
            const bottom = Y0 + h, U1 = units(), gap = 12;
            const boost = val('boost', 5000), torque = val('torque', 5000), pedal = val('pedal', 5000);
            const bImp = settings.get('units') === 'imperial';
            const bConv = (v) => bImp ? v * 14.5038 : v, bU = bImp ? 'psi' : 'бар', bD = bImp ? 1 : 2;
            const tConv = (v) => bImp ? v * 0.737562 : v, tU = bImp ? 'lb-ft' : 'Н·м';

            /* большая карточка двигателя: модуль engine_view рисует её целиком (600×260) */
            const eh = 260, ew = 600;
            const rpm = val('rpm', 5000), cool = val('coolant', 8000), oil = val('oil', 8000);
            const engRaw = val('engineState', 8000);
            const engOn = engRaw === 'running' || (engRaw == null && U.isNum(rpm) && rpm > 350);
            const powerKw = U.isNum(torque) && U.isNum(rpm) ? torque * rpm / 9549 : null;
            EngineView.drawEngine(cv, X0, Y0, ew, eh, {
                rpm: rpm, coolant: cool, oil: oil, torque: torque, power: powerKw, running: engOn,
            }, { now: Date.now(), redline: 6500, accent: MBLUE });

            /* справа 2×2 карточки */
            const rx0 = X0 + ew + gap, cw = Math.floor((W - X0 - rx0 - gap) / 2), ch = 124;
            const cards = [
                { id: 'speed', label: 'Скорость', value: val('speed', 5000) == null ? null : U1.speed(val('speed', 5000)), unit: U1.speedU, color: IVORY, d: 0, hist: convHist(hist('speed'), U1.speed) },
                { id: 'boost', label: 'Наддув', value: boost == null ? null : bConv(boost), unit: bU, color: MBLUE, hist: convHist(hist('boost'), bConv), d: bD },
                { id: 'torque', label: 'Момент двигателя', value: torque == null ? null : tConv(torque), unit: tU, color: IVORY, hist: convHist(hist('torque'), tConv), d: 0 },
                { id: 'pedal', label: 'Педаль газа', value: pedal, unit: '%', color: MBLUE, hist: hist('pedal'), d: 0 },
            ];
            cards.forEach((c, i) => {
                const x = rx0 + (i % 2) * (cw + gap), y = Y0 + Math.floor(i / 2) * (ch + gap);
                const p = U.card(cv, x, y, cw, ch, { accent: c.color, r: 8 });
                U.label(cv, c.label, p.x, y + 30, T.dim, 12, 'left', 1.05);
                const vc = (c.color === MBLUE || c.color === MINT) ? IVORY : c.color;
                const vw = cv.text(U.formatNumber(c.value, c.d), p.x, y + 79, 42, c.value == null ? T.dim : vc, { font: 'num' });
                cv.text(c.unit, p.x + vw + 6, y + 79, 15, T.dim, { font: 'bold', spacing: 0.2 });
                U.sparkline(cv, c.hist || hist(c.id), p.x, y + 90, p.w, 18, c.color, { windowMs: 120000, fillA: 0.12, width: 2.2 });
            });

            const cy = Y0 + eh + gap, chH = bottom - cy;
            const cp = U.card(cv, X0, cy, W - 2 * X0, chH, { accent: 'M', r: 8 });
            U.cardTitle(cv, cp.x, cy + 28, 'Тренды', { accent: 'M' });
            cv.text('Последние 5 минут · текущие значения', cp.right, cy + 28, 12, T.dim, { align: 'right' });
            const panels = [
                { label: 'Обороты', unit: 'об/мин', color: MBLUE, hist: hist('rpm'), value: val('rpm', 5000), d: 0 },
                { label: 'Скорость', unit: U1.speedU, color: MRED, hist: convHist(hist('speed'), U1.speed), value: val('speed', 5000) == null ? null : U1.speed(val('speed', 5000)), d: 0 },
                { label: 'ОЖ / масло', unit: U1.tempU, color: MBLUE, hist: null, series: [
                    { hist: convHist(hist('coolant'), U1.temp), color: MBLUE, min: 40, max: 130, fillA: 0.05 },
                    { hist: convHist(hist('oil'), U1.temp), color: AMBER, min: 40, max: 130, fill: false },
                ], value: null, d: 0 },
            ];
            const pw = Math.floor((cp.w - 2 * 20) / 3);
            panels.forEach((pn, i) => {
                const px = cp.x + i * (pw + 20), top = cy + 44, ph = chH - 44 - 14;
                if (i > 0) cv.line(px - 10, top + 6, px - 10, cy + chH - 14, 1, withAlpha(T.panelEdge, 0.6));
                cv.text(pn.label, px, top + 4, 12, T.dim, { font: 'bold', spacing: 0.3 });
                if (pn.series) {
                    cv.text(U.formatNumber(val('coolant', 5000) == null ? null : U1.temp(val('coolant', 5000)), 0) + ' / ' + U.formatNumber(val('oil', 5000) == null ? null : U1.temp(val('oil', 5000)), 0) + ' ' + U1.tempU, px + pw, top + 4, 12, IVORY, { align: 'right' });
                    U.multiChart(cv, px, top + 16, pw, ph - 16, pn.series, { windowMs: 300000, rows: 2, cols: 6, empty: 'Ожидание температуры...' });
                } else {
                    cv.text(U.formatNumber(pn.value, pn.d) + ' ' + pn.unit, px + pw, top + 4, 12, IVORY, { align: 'right' });
                    U.multiChart(cv, px, top + 16, pw, ph - 16, [{ hist: pn.hist, color: pn.color, fillA: 0.11, width: 2.3 }], { windowMs: 300000, rows: 2, cols: 6, empty: 'Ожидание данных...' });
                }
            });
        }

        /* ================= СИСТЕМЫ ================= */
        function drawSystems(cv, h) {
            const U1 = units(), gap = GAP;
            const cw = Math.floor((W - 2 * X0 - gap) / 2), chh = Math.floor((h - gap) / 2);
            const xs = [X0, X0 + cw + gap], ys = [Y0, Y0 + chh + gap];
            const batt = val('batteryPct', 20000), cool = val('coolant', 20000), oil = val('oil', 20000), gb = val('gearbox', 20000), amb = val('ambient', 30000);

            /* АКБ */
            let x = xs[0], y = ys[0], p = U.card(cv, x, y, cw, chh, { accent: 'M', r: 8 });
            U.cardTitle(cv, p.x, y + 30, 'АКБ 12 В', { accent: 'M' });
            const bcx = x + 102, bcy = y + chh / 2 + 6;
            const bc = batteryColor(batt);
            U.ring(cv, bcx, bcy, 58, 7, batt == null ? 0 : batt / 100, bc, { a0: -135, span: 270, ticks: 16 });
            cv.text(batt == null ? '--' : String(Math.round(batt)), bcx, bcy + 12, 38, batt == null ? T.dim : IVORY, { font: 'num', align: 'center' });
            cv.text('%', bcx, bcy + 32, 14, T.dim, { align: 'center' });
            U.label(cv, 'Заряд', bcx, bcy + 86, T.dim, 10, 'center', 1);
            const vx = p.x + 198, vv = volt != null && Date.now() - voltAt < 60000 ? volt : (demoActive ? 14.1 : null);
            const vw = vv == null ? 52 : cv.textWidth(vv.toFixed(1), 46, { font: 'num' });
            cv.text(vv == null ? '--' : vv.toFixed(1), vx, y + 92, 46, vv == null ? T.dim : (vv < 12.2 ? CORAL : vv > 15.2 ? AMBER : IVORY), { font: 'num' });
            cv.text('В', vx + vw + 7, y + 92, 18, T.dim, { font: 'bold' });
            const vState = vv == null ? 'Напряжение ещё не прочитано' : vv < 12.2 ? 'Низкое — проверьте АКБ и зарядку' : vv < 13.2 ? 'Напряжение покоя' : vv > 15.2 ? 'Повышенное напряжение зарядки' : 'Зарядка идёт';
            cv.text(fitLine(cv, vState, 14, p.right - vx), vx, y + 116, 14, vv != null && vv < 12.2 ? CORAL : T.dim);
            U.sparkline(cv, hist('batteryPct'), vx, y + 130, p.right - vx, 44, bc, { windowMs: 300000, fillA: 0.12, width: 2.4 });
            cv.text(fitLine(cv, 'Напряжение АКБ читается по запросу (только чтение).', 12, p.right - vx), vx, y + chh - 18, 12, T.dim);

            /* Температуры */
            x = xs[1]; y = ys[0]; p = U.card(cv, x, y, cw, chh, { accent: AMBER, r: 8 });
            U.cardTitle(cv, p.x, y + 30, 'Температуры', { accent: AMBER });
            const th = [
                { label: 'ОЖ', v: cool, min: 40, max: 130, color: tempColor(cool, 'coolant'), unit: U1.tempU, normal: [70, 105], redFrom: 115 },
                { label: 'Масло ДВС', v: oil, min: 50, max: 150, color: tempColor(oil, 'oil'), unit: U1.tempU, normal: [70, 120], redFrom: 135 },
                { label: 'Масло АКПП', v: gb, min: 30, max: 140, color: tempColor(gb, 'gearbox'), unit: U1.tempU, normal: [50, 105], redFrom: 120 },
                { label: 'За бортом', v: amb, min: -20, max: 45, color: MBLUE, unit: U1.tempU, normal: null, redFrom: null },
            ];
            th.forEach((r, i) => {
                const yy = y + 68 + i * 34;
                cv.text(r.label, p.x, yy, 15, IVORY);
                const vc = r.v == null ? T.dim : (r.color === MBLUE || r.color === MINT ? IVORY : r.color);
                cv.text(r.v == null ? '-- ' + r.unit : U.formatNumber(U1.temp(r.v), 0) + ' ' + r.unit, p.right, yy, 18, vc, { font: 'bold', align: 'right' });
                U.hbar(cv, p.x, yy + 8, p.w, 5, r.v, r.min, r.max, r.color, r.redFrom != null ? { redFrom: r.redFrom } : undefined);
                if (r.normal) { cv.fillRect(p.x + p.w * (r.normal[0] - r.min) / (r.max - r.min), yy + 6, 1, 9, withAlpha(T.text, 0.26)); cv.fillRect(p.x + p.w * (r.normal[1] - r.min) / (r.max - r.min), yy + 6, 1, 9, withAlpha(T.text, 0.26)); }
            });

            /* Шины */
            x = xs[0]; y = ys[1]; p = U.card(cv, x, y, cw, chh, { accent: 'M', r: 8 });
            U.cardTitle(cv, p.x, y + 30, 'Шины', { accent: 'M' });
            const tyreKeys = ['FL', 'FR', 'RL', 'RR'];
            const anyTyre = tyreKeys.some((k) => val('p' + k, 30000) != null);
            if (!anyTyre) {
                cv.text('Авто не передаёт данные о шинах', x + cw / 2, y + chh / 2 + 12, 20, T.dim, { align: 'center' });
            } else {
                const td = {};
                tyreKeys.forEach((k) => { td['p' + k] = val('p' + k, 30000); td['pt' + k] = val('pt' + k, 30000); td['t' + k] = val('t' + k, 30000); });
                CarView.drawCarTyres(cv, p.x, y + 42, p.w, chh - 42 - 8, td, {
                    press: U1.press, pressU: U1.pressU, temp: U1.temp, tempU: U1.tempU,
                    decimals: settings.get('units') === 'imperial' ? 0 : 1, now: Date.now(),
                });
            }

            /* Обслуживание */
            x = xs[1]; y = ys[1]; p = U.card(cv, x, y, cw, chh, { accent: 'M', r: 8 });
            U.cardTitle(cv, p.x, y + 30, 'Обслуживание', { accent: 'M' });
            const cbs = cbsList();
            if (!cbs.length) {
                cv.text('Авто не передаёт данные ТО', x + cw / 2, y + chh / 2 + 6, 20, T.dim, { align: 'center' });
                cv.text('Список появится, когда приборная панель его передаст.', x + cw / 2, y + chh / 2 + 36, 13, T.dim, { align: 'center' });
            } else {
                const COL = { 1: CORAL, 2: AMBER, 4: AMBER, 3: MINT, 0: T.dim };
                cbs.slice(0, 4).forEach((s, i) => {
                    const yy = y + 66 + i * 33, c = COL[s.colour] || T.dim;
                    cv.roundRect(p.x, yy - 13, 3, 14, 1.5, c);
                    cv.text(fitLine(cv, s.name, 16, 300), p.x + 12, yy, 16, IVORY, { font: 'bold' });
                    const state = s.colour === 1 ? 'Пора' : s.colour === 2 || s.colour === 4 ? 'Скоро' : s.colour === 3 ? 'ОК' : '';
                    const right = [s.way, s.date].filter(Boolean).join(' · ');
                    if (right) cv.text(fitLine(cv, right, 14, 250), p.right, yy, 14, c, { align: 'right' });
                    else if (state) cv.text(state, p.right, yy, 14, c, { align: 'right', font: 'bold' });
                });
            }
            U.label(cv, 'Только чтение · сброс ТО недоступен', p.x, y + chh - 16, MBLUE, 9, 'left', 0.7);
        }

        /* ================= ДИНАМИКА ================= */
        function drawDrive(cv, h) {
            const U1 = units();
            const gl = val('gLong', 3000), gt = val('gLat', 3000), yaw = val('yaw', 3000), steer = val('steer', 3000), roll = val('roll', 3000), pitch = val('pitch', 3000);

            /* круг перегрузок */
            const gx = X0, gw = 360, gp = U.card(cv, gx, Y0, gw, h, { accent: 'M', r: 8 });
            U.cardTitle(cv, gp.x, Y0 + 32, 'Перегрузки', { accent: 'M' });
            const gcx = gx + gw / 2, gcy = Y0 + 208, gr = 122;
            U.frictionCircle(cv, gcx, gcy, gr, gl, gt, gTrail, { max: 1.5 });
            cv.text(U.formatNumber(gl, 2), gp.x, Y0 + h - 62, 30, IVORY, { font: 'num' });
            cv.text('g разгон / торможение', gp.x, Y0 + h - 42, 11, T.dim);
            cv.text(U.formatNumber(gt, 2), gp.right, Y0 + h - 62, 30, IVORY, { font: 'num', align: 'right' });
            cv.text('g боковая', gp.right, Y0 + h - 42, 11, T.dim, { align: 'right' });
            U.label(cv, 'След · 60 точек', gcx, Y0 + h - 14, T.dim, 9, 'center', 1);

            /* скорость и двигатель */
            const cx = X0 + gw + GAP, cw = 420, cp = U.card(cv, cx, Y0, cw, h, { accent: 'M', r: 8 });
            U.cardTitle(cv, cp.x, Y0 + 32, 'Динамика', { accent: 'M' });
            const sp = val('speed', 5000);
            const sv = sp == null ? null : U1.speed(sp);
            const sw = cv.text(U.formatNumber(sv, 0), cp.x, Y0 + 132, 88, sv == null ? T.dim : IVORY, { font: 'num' });
            cv.text(U1.speedU, cp.x + sw + 8, Y0 + 132, 18, T.dim, { font: 'bold' });
            cv.text(fitLine(cv, val('gear', 10000) || '—', 84, 150, 'bold'), cp.right, Y0 + 132, 84, IVORY, { font: 'bold', align: 'right' });
            const rpm = val('rpm', 4000);
            cv.text('Обороты', cp.x, Y0 + 166, 13, T.dim);
            cv.text(U.formatNumber(rpm, 0) + ' об/мин', cp.right, Y0 + 166, 15, IVORY, { font: 'bold', align: 'right' });
            U.hbar(cv, cp.x, Y0 + 176, cp.w, 7, rpm, 0, 8000, MBLUE, { redFrom: 6500 });
            cv.line(cp.x, Y0 + 208, cp.right, Y0 + 208, 1, withAlpha(T.panelEdge, 0.8));
            const tq = val('torque', 5000), pw = val('powerPct', 5000), ped = val('pedal', 5000);
            const imp = settings.get('units') === 'imperial';
            cv.text('Момент', cp.x, Y0 + 240, 15, IVORY);
            cv.text(tq == null ? '— Н·м' : U.formatNumber(imp ? tq * 0.737562 : tq, 0) + (imp ? ' lb-ft' : ' Н·м'), cp.right, Y0 + 240, 19, IVORY, { font: 'bold', align: 'right' });
            U.hbar(cv, cp.x, Y0 + 250, cp.w, 5, tq, 0, 700, AMBER);
            cv.text('Мощность (спорт)', cp.x, Y0 + 288, 15, IVORY);
            cv.text(pw == null ? '— %' : U.formatNumber(pw, 0) + ' %', cp.right, Y0 + 288, 19, IVORY, { font: 'bold', align: 'right' });
            U.hbar(cv, cp.x, Y0 + 298, cp.w, 5, pw, 0, 100, MBLUE);
            cv.text('Педаль газа', cp.x, Y0 + 336, 15, IVORY);
            cv.text(ped == null ? '— %' : U.formatNumber(ped, 0) + ' %', cp.right, Y0 + 336, 19, IVORY, { font: 'bold', align: 'right' });
            U.hbar(cv, cp.x, Y0 + 346, cp.w, 5, ped, 0, 100, MBLUE);
            cv.line(cp.x, Y0 + 374, cp.right, Y0 + 374, 1, withAlpha(T.panelEdge, 0.8));
            cv.text('Двигатель: ' + engineText(val('engineState', 8000)).toLowerCase() + ' · Передача ' + (val('gear', 10000) || '—'), cp.x, Y0 + 402, 14, T.dim);
            cv.text('Только чтение сигналов авто', cp.x, Y0 + h - 16, 12, T.dim);

            /* телеметрия */
            const rx = cx + cw + GAP, rw = W - X0 - rx, rp = U.card(cv, rx, Y0, rw, h, { accent: 'M', r: 8 });
            U.cardTitle(cv, rp.x, Y0 + 32, 'Телеметрия', { accent: 'M' });
            const chW = 390, chX = rp.x, chY = Y0 + 62, chH = 204;
            cv.text('Ускорения', chX, chY, 12, T.dim, { font: 'bold', spacing: 0.3 });
            cv.text('вперёд / вбок · g', chX + chW, chY, 11, T.dim, { align: 'right' });
            U.multiChart(cv, chX, chY + 10, chW, chH - 10, [
                { hist: hist('gLong'), color: AMBER, min: -1.2, max: 1.2, fillA: 0.08, width: 2.2 },
                { hist: hist('gLat'), color: MINT, min: -1.2, max: 1.2, fill: false, width: 2.2 },
            ], { windowMs: 120000, rows: 4, cols: 6, empty: 'Ожидание датчика ускорений...' });
            const ox = chX + chW + 26;
            const readouts = [
                { label: 'Рыскание', value: yaw, unit: '°/с', d: 0, color: MINT },
                { label: 'Руль', value: steer, unit: '°', d: 0, color: AMBER },
                { label: 'Крен', value: roll, unit: '°/с', d: 0, color: BLUE },
                { label: 'Тангаж', value: pitch, unit: '°/с', d: 0, color: BLUE },
            ];
            readouts.forEach((r, i) => {
                const yy = chY + i * 52;
                cv.text(r.label, ox, yy + 2, 12, T.dim, { font: 'bold', spacing: 0.3 });
                const vw = cv.text(U.formatNumber(r.value, r.d), ox, yy + 32, 28, r.value == null ? T.dim : r.color, { font: 'num' });
                cv.text(r.unit, ox + vw + 6, yy + 32, 12, T.dim);
            });
            const maxOf = (arr, fn) => { let m = null; (arr || []).forEach((p) => { if (p && U.isNum(p.v)) { const v = fn(p.v); if (m == null || v > m) m = v; } }); return m; };
            const brakePeak = maxOf(hist('gLong'), (v) => -v);
            const peaks = [
                { label: 'Макс. разгон', value: maxOf(hist('gLong'), (v) => Math.max(0, v)), unit: 'g', color: MBLUE },
                { label: 'Макс. торможение', value: brakePeak == null ? null : Math.max(0, brakePeak), unit: 'g', color: CORAL },
                { label: 'Макс. боковая', value: maxOf(hist('gLat'), (v) => Math.abs(v)), unit: 'g', color: IVORY },
            ];
            cv.line(rp.x, Y0 + 300, rp.right, Y0 + 300, 1, withAlpha(T.panelEdge, 0.8));
            const pkW = Math.floor((rp.w - 2 * 14) / 3);
            peaks.forEach((pk, i) => {
                const px = rp.x + i * (pkW + 14), py = Y0 + 318;
                cv.roundRect(px, py, pkW, 92, 4, withAlpha(T.track, 0.55));
                cv.strokeRoundRect(px, py, pkW, 92, 4, 1, withAlpha(T.panelEdge, 0.9));
                U.label(cv, pk.label, px + 14, py + 24, T.dim, 10, 'left', 0.8);
                const vw = cv.text(U.formatNumber(pk.value, 2), px + 14, py + 66, 34, pk.value == null ? T.dim : pk.color, { font: 'num' });
                cv.text(pk.unit, px + 14 + vw + 5, py + 66, 14, T.dim);
            });
            cv.text('Пики — за последние 5 минут по данным датчика ускорений.', rp.x, Y0 + h - 16, 12, T.dim);
        }

        /* ---------- кадр ---------- */
        async function render() {
            demoActive = demoLiveNow();
            if (demoActive) demoSource.tick(demoState);
            syncView();
            if (U.isNum(val('gLong', 3000)) && U.isNum(val('gLat', 3000))) {
                const now = Date.now();
                if (now - gPushAt >= 200) { gPushAt = now; gTrail.push([live('gLong'), live('gLat')]); if (gTrail.length > 60) gTrail.shift(); }
            }
            const cv = ctx.canvas(W, H).clear(T.bg);
            const bottom = G.pageBottom(cv), h = bottom - Y0;
            lastH = h;
            if (page < 0 || page >= PAGES.length) page = 0;
            [drawOverview, drawFaults, drawLive, drawSystems, drawDrive][page](cv, h);
            const badges = [];
            if (demoActive || (scanner.scan && scanner.scan.demo)) badges.push({ text: 'Демо', color: 'warn' });
            badges.push({ text: 'Только чтение', color: 'ok' });
            G.frame(cv, T, TABS, page, badges);
            if (!render.n) { render.n = 1; log.info('first frame drawn'); }
            await ui.image('MAIN_GFX', cv);
        }

        ctx.loop('MAIN', 10, render);
        log.info('Pulse Diagnostics started');
        try { await render(); } catch (e) { log.warn('first render: ' + e.message); }
        if (page === 1 && !scanner.scan && settings.get('autoScan') !== false && visible) startScan();
    },
});
