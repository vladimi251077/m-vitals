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

/* ---------- 3. boot the real app with demo data on the real recorder ---------- */
const { Recorder } = require(path.join(KIT, 'record'));
const themes = require(path.join(KIT, 'themes'));
const SPEC = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
const realSetInterval = global.setInterval;
global.setInterval = () => ({ unref() {} });
function mkdirp(d) { if (!fs.existsSync(d)) { mkdirp(path.dirname(d)); fs.mkdirSync(d); } }
function rmdir(d) { if (!fs.existsSync(d)) return; fs.readdirSync(d).forEach((f) => { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) rmdir(p); else fs.unlinkSync(p); }); fs.rmdirSync(d); }
async function boot(dir, over) {
    delete require.cache[path.join(APP, 'main.js')];
    require(path.join(APP, 'main.js'));
    const S = {}; SPEC.settings.forEach((s) => { S[s.key] = s.default; }); Object.assign(S, over || {});
    const clicks = {}, texts = []; let frame = null, last = null, tab = null;
    const widget = { active: false, fn: null, fps: 0, cells: {}, changes: [] };
    const ctx = {
        ui: {
            onClick(n, fn) { clicks[n] = fn; }, text() {}, image: async () => {}, onVisible() {}, onFocus() {},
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
        signals: { watch: () => Promise.resolve({ available: false, shutdown: () => Promise.resolve() }), on() {}, onAvailable() {}, proxy: () => Promise.resolve({}), call: () => Promise.resolve({}) },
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
        draw, go, clicks, texts, S,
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

        // home-screen widget: big picture + small text cells, demo and real no-data paths
        assert(SPEC.startWidget && SPEC.startWidget.layout === 'LT_Table_OnlineApps_DriveRecorderWidget', 'startWidget spec is present');
        assert(SPEC.startWidget.scale === 2 && SPEC.startWidget.size[0] === 384 && SPEC.startWidget.size[1] === 256, 'widget picture is 384x256 at 2x');
        assert.strictEqual(SPEC.startWidget.cells.background[0], false, 'native HMI widget background/scrim is off');
        b.widget.setActive(true);
        b.widget.resetCells();
        let wSmall = await b.widget.draw({ spawnId: 1, big: false, visible: true });
        assert.strictEqual(wSmall, null, 'small widget is text cells, no picture');
        const cell = (spawn, name) => b.widget.cells[spawn + ':' + name] && b.widget.cells[spawn + ':' + name].value;
        assert.strictEqual(cell(1, 'Title'), 'Pulse');
        assert(/^Coolant \d+C$/.test(cell(1, 'TextRecordings') || ''), 'small coolant: ' + cell(1, 'TextRecordings'));
        assert(/^Oil \d+C$/.test(cell(1, 'TextCam') || ''), 'small oil: ' + cell(1, 'TextCam'));
        assert(/^Gearbox \d+C$/.test(cell(1, 'TimeElapsed') || ''), 'small gearbox: ' + cell(1, 'TimeElapsed'));
        assert(/^Faults 9 \| 12V \d+%$/.test(cell(1, 'TimeRemaining') || ''), 'small faults + battery: ' + cell(1, 'TimeRemaining'));
        assert.strictEqual(cell(1, 'ProgressbarVisible'), true, 'small battery bar visible');
        assert(cell(1, 'Progress') > 0.7 && cell(1, 'Progress') < 0.9, 'small battery progress: ' + cell(1, 'Progress'));
        const big = await b.widget.draw({ spawnId: 2, big: true, visible: true });
        assert(big && big.w === 768 && big.h === 512, 'big widget is 768x512 pixels');
        assert(big.d.some((x) => x > 0), 'big widget draws a picture');
        assert.strictEqual(big.d[3], 255, 'big widget has its own opaque full-bleed panel; native HMI background is off');
        assert(big.d[0] > 180 && big.d[1] > 190 && big.d[2] > 200, 'default widget palette is light and bright: ' + [big.d[0], big.d[1], big.d[2]].join(','));
        assert.strictEqual(cell(2, 'Title'), '', 'big widget hides the HMI title');
        assert.strictEqual(cell(2, 'background'), false, 'placed widget explicitly turns the native background off');
        assert.strictEqual(cell(1, 'background'), false, 'small widget explicitly turns the native background off');
        assert.strictEqual(b.widget.fps, 4, 'widget redraw rate');

        // without demo and without a scan: graceful dashes, no invented values
        b2.widget.setActive(true);
        b2.widget.resetCells();
        await b2.widget.draw({ spawnId: 1, big: false, visible: true });
        const cell2 = (spawn, name) => b2.widget.cells[spawn + ':' + name] && b2.widget.cells[spawn + ':' + name].value;
        assert.strictEqual(cell2(1, 'Title'), 'Pulse');
        assert.strictEqual(cell2(1, 'TextRecordings'), 'Coolant --', 'real no-data coolant');
        assert.strictEqual(cell2(1, 'TextCam'), 'Oil --', 'real no-data oil');
        assert.strictEqual(cell2(1, 'TimeElapsed'), 'Gearbox --', 'real no-data gearbox');
        assert.strictEqual(cell2(1, 'TimeRemaining'), 'Faults -- | 12V --%', 'real no-data faults+battery');
        assert.strictEqual(cell2(1, 'ProgressbarVisible'), false, 'no battery bar without data');
        const big2 = await b2.widget.draw({ spawnId: 2, big: true, visible: true });
        assert(big2 && big2.w === 768 && big2.h === 512 && big2.d.some((x) => x > 0), 'big widget draws without vehicle data');
        try { rmdir(dir2); } catch (e) { /* ignore */ }

        console.log('diag_hub: ' + allow.length + ' allowed requests, ' + deny.length + ' blocked, model checks, ' + 5 + ' pages rendered, widget big+small.');
        console.log('M Vitals / Pulse Diagnostics read-only checks passed.');
    } finally {
        Module._load = load; global.setInterval = realSetInterval;
        try { rmdir(dir); } catch (e) { /* ignore */ }
    }
    process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
