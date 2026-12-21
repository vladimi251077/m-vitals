'use strict';
/**
 * faults.js - fault-memory scans and fault context over the read-only link.
 *
 * Scan   : UDS 19 02 <mask> to all units (read-only; mask 0x0C current, 0xFF incl. history).
 * Context: 19 03 snapshot list, 19 04 snapshot records (max 8), 19 06 extended data - fixed reads.
 * There is no clear/reset code path anywhere in this app.
 */
const fs = require('fs');
const path = require('path');
const { ReadOnlyLink } = require('./link');
const M = require('./model');
const DTC = require('./dtc_info');
const DEMO = require('./demo');
const hex = M.hex;

const MAX_RECORDS = 8;
const MAX_FILE = 262144;

class FaultScanner {
    constructor(o) {
        this.signals = o.signals; this.log = o.log; this.settings = o.settings; this.dataDir = o.dataDir;
        this.onUpdate = o.onUpdate || function () {};
        this.isDemoMode = o.isDemo || function () { return false; };
        this.link = null; this.linkPromise = null;
        this.busy = false; this.detailBusy = false;
        this.phase = 'idle';           // idle | connecting | scanning | done | error
        this.message = '';
        this.replies = 0;
        this.startedAt = 0;
        this.scan = null; this.prev = null;
        this.context = null; this.contextKey = null;
        this.variants = {};            // addr -> SGBD variant name (KOMB_G11, DME8FF_R, ...) or ''
        this.variantBusy = {};
        this.stats = { sent: 0, replies: 0, blocked: 0 };
        this._load();
    }

    /** SGBD-вариант блока (чтение 22 F1 50, только чтение) — для точного поиска описания DTC. */
    getVariant(addr) {
        if (this.variants[addr] !== undefined) return Promise.resolve(this.variants[addr]);
        if (this.variantBusy[addr]) return this.variantBusy[addr];
        const p = (async () => {
            try {
                if (this.scan && this.scan.demo) { this.variants[addr] = DEMO.DEMO_VARIANTS[addr] || ''; return this.variants[addr]; }
                const link = await this.getLink();
                if (!link || !link.available) return '';
                link.wake(addr);
                const u = await link.read(addr, 0xF150, 1500);
                let v = '';
                if (u && u[0] === 0x62 && u[1] === 0xF1 && u[2] === 0x50 && u.length >= 6) {
                    const id = hex(((u[3] << 16) | (u[4] << 8) | u[5]) >>> 0, 6);
                    v = DTC.variantOf(addr, id);
                }
                if (u !== undefined) this.variants[addr] = v || '';
                return this.variants[addr] || '';
            } catch (e) {
                this.log.warn('variant ' + hex(addr) + ': ' + e.message);
                return '';
            } finally { delete this.variantBusy[addr]; }
        })();
        this.variantBusy[addr] = p;
        return p;
    }

    /** Локальное описание кода ошибки (русский текст + пояснение); не требует запросов к авто. */
    describe(addr, code) {
        const variant = this.variants[addr] || '';
        const d = DTC.describe(addr, code, variant);
        const e = DTC.explain({ text: d.text, original: d.original, unit: (M.ECU_RU[addr] || ('Блок 0x' + hex(addr))) });
        return { text: d.text, original: d.original, source: d.source, possible: d.possible, what: e.what, check: e.check, variant: variant };
    }

    get file() { return path.join(this.dataDir, 'last_scan.json'); }
    get prevFile() { return path.join(this.dataDir, 'prev_scan.json'); }

    _read(file) {
        try {
            if (!fs.existsSync(file)) return null;
            const st = fs.statSync(file);
            if (st.size > MAX_FILE) return null;
            return M.sanitizeScan(JSON.parse(fs.readFileSync(file, 'utf8')));
        } catch (e) { this.log.warn('scan file ' + path.basename(file) + ': ' + e.message); return null; }
    }

    _load() {
        this.scan = this._read(this.file);
        this.prev = this._read(this.prevFile);
        if (this.scan) this.phase = 'done';
    }

    _save() {
        try {
            if (this.scan) fs.writeFileSync(this.file, JSON.stringify(this.scan));
            if (this.prev) fs.writeFileSync(this.prevFile, JSON.stringify(this.prev));
        } catch (e) { this.log.warn('save scan: ' + e.message); }
    }

    /** Link is created once, lazily; Diag's sleep guard keeps it quiet while parked/off. */
    getLink() {
        if (this.link) return Promise.resolve(this.link);
        if (this.linkPromise) return this.linkPromise;
        this.linkPromise = Promise.resolve().then(async () => {
            const link = new ReadOnlyLink(this.signals, this.log);
            this.link = link;
            try { await link.init(); } catch (e) { this.log.warn('diagnostic link init: ' + e.message); }
            this.stats.sent = link.stats.sent; this.stats.replies = link.stats.replies; this.stats.blocked = link.stats.blocked;
            this.log.info('diagnostic link ready (available=' + link.available + ')');
            return link;
        }).catch((e) => { this.linkPromise = null; throw e; });
        return this.linkPromise;
    }

    /** True when a scan should use simulated data (explicit Demo, or Auto without a diagnostic link). */
    async wantDemo() {
        if (this.isDemoMode()) return true;
        if (this.settings.get('demo') === 'off') return false;
        const link = await this.getLink();
        return !link.available;
    }

    /** Scan all units. Only one scan at a time; resolves with the new scan (or null on failure). */
    async runScan() {
        if (this.busy) return null;
        this.busy = true; this.phase = 'connecting'; this.message = 'Подготовка сканирования...'; this.replies = 0; this.startedAt = Date.now();
        this.onUpdate();
        try {
            const demo = await this.wantDemo();
            if (demo) {
                this._commit(DEMO.scan());
                this.phase = 'done'; this.message = 'Демо-скан — запросы в авто не отправлялись';
                this.log.info('fault scan: demo');
                return this.scan;
            }
            const link = await this.getLink();
            if (this.isDemoMode()) { this._commit(DEMO.scan()); this.phase = 'done'; this.message = 'Демо-скан — запросы в авто не отправлялись'; return this.scan; }
            this.phase = 'scanning'; this.message = 'Чтение памяти ошибок (UDS 19 02)...';
            const mask = this.settings.get('scope') === 'all' ? 0xFF : 0x0C;
            const replies = await link.scanFaults(mask, { onReply: (ecu, n) => { this.replies = n; this.message = 'Чтение памяти ошибок... ответило блоков: ' + n; this.onUpdate(); } });
            const ecus = [];
            replies.forEach((p, addr) => { ecus.push({ addr, nrc: p && p.ok ? null : (p ? p.nrc : null), dtcs: p && p.ok ? p.dtcs.map((d) => ({ code: d.code, status: d.status })) : [] }); });
            this.stats.sent = link.stats.sent; this.stats.replies = link.stats.replies; this.stats.blocked = link.stats.blocked;
            this._commit({ at: Date.now(), demo: false, ecus });
            const c = this.counts();
            this.phase = 'done';
            this.message = !ecus.length ? 'Ни один блок не ответил — включено ли зажигание?' : 'Скан завершён: ошибок — ' + c.total + ', ответило блоков — ' + this.answering();
            this.log.info('fault scan: ' + this.message);
            return this.scan;
        } catch (e) {
            this.phase = 'error'; this.message = 'Ошибка сканирования — повторите попытку';
            this.log.warn('fault scan: ' + e.message);
            return null;
        } finally {
            this.busy = false;
            if (this.link) { this.stats.sent = this.link.stats.sent; this.stats.replies = this.link.stats.replies; this.stats.blocked = this.link.stats.blocked; }
            this.onUpdate();
        }
    }

    _commit(scan) {
        if (scan && !scan.demo && this.scan && !this.scan.demo) this.prev = this.scan;
        else if (scan && scan.demo && this.scan && this.scan.demo) this.prev = this.scan;
        this.scan = scan;
        if (!scan.demo) this._save();
    }

    /** Units that replied to 19 02 (with or without faults). */
    answering() { return this.scan ? this.scan.ecus.filter((e) => e.nrc == null).length : 0; }

    /** Flatten the scan into fault rows + counts. */
    collect() {
        if (!this.scan) return { faults: [], counts: { active: 0, pending: 0, stored: 0, history: 0, total: 0 }, silent: [], refused: [], units: 0 };
        const map = new Map();
        this.scan.ecus.forEach((e) => map.set(e.addr, { ok: e.nrc == null, nrc: e.nrc, dtcs: e.dtcs }));
        const r = M.collectFaults(map);
        r.demo = !!this.scan.demo;
        r.at = this.scan.at;
        return r;
    }

    counts() { return this.collect().counts; }

    /** What changed against the scan before: { fresh: Set(key), gone: [fault], at }. */
    diff() {
        if (!this.scan || !this.prev || !!this.prev.demo !== !!this.scan.demo) return null;
        const key = (addr, d) => addr + ':' + String(d.code).toUpperCase();
        const was = new Set(), now = new Set(), fresh = new Set(), gone = [];
        const both = new Set(this.prev.ecus.map((e) => e.addr).filter((a) => this.scan.ecus.some((e) => e.addr === a && e.nrc == null)));
        this.prev.ecus.forEach((e) => { if (e.nrc == null) e.dtcs.forEach((d) => was.add(key(e.addr, d))); });
        this.scan.ecus.forEach((e) => {
            if (e.nrc != null) return;
            e.dtcs.forEach((d) => { now.add(key(e.addr, d)); if (both.has(e.addr) && !was.has(key(e.addr, d))) fresh.add(key(e.addr, d)); });
        });
        this.prev.ecus.forEach((e) => { if (both.has(e.addr)) e.dtcs.forEach((d) => { if (!now.has(key(e.addr, d))) gone.push({ addr: e.addr, code: d.code, status: d.status }); }); });
        return { at: this.prev.at, fresh, gone };
    }

    /** Read the snapshot/extended records for one fault. Read-only, on demand. */
    async readContext(addr, code) {
        const ck = addr + ':' + code;
        if (this.detailBusy) return null;
        if (this.context && this.contextKey === ck) return this.context;
        this.detailBusy = true;
        this.contextKey = ck; this.context = { at: Date.now(), addr, code, loading: true, ids: null, snapshots: [], extended: null, refused: {}, silent: [] };
        this.onUpdate();
        try {
            if (this.scan && this.scan.demo) {
                await new Promise((r) => setTimeout(r, 250));
                this.context = Object.assign({ demo: true, addr, code }, DEMO.context(code));
                return this.context;
            }
            const link = await this.getLink();
            if (!link.available) { this.context = null; this.contextKey = null; return null; }
            const out = { at: Date.now(), addr, code, ids: null, snapshots: [], extended: null, refused: {}, silent: [] };
            const nrc = (u) => (u && u[0] === 0x7F && u[1] === 0x19 ? u[2] : null);
            const r3 = await link.faultIds(addr, code);
            if (r3 === undefined) { this.context = null; this.contextKey = null; return null; }
            if (!r3) out.silent.push('snapshot list');
            else if (nrc(r3) !== null) out.refused.snapshots = nrc(r3);
            else out.ids = M.parseFaultIds(r3, code) || [];
            for (const rec of (out.ids || []).slice(0, MAX_RECORDS)) {
                const r4 = await link.faultSnapshot(addr, code, rec);
                if (r4 === undefined) { this.context = null; this.contextKey = null; return null; }
                if (!r4) { out.silent.push('snapshot ' + rec); continue; }
                if (nrc(r4) !== null) { out.refused['snapshot ' + rec] = nrc(r4); continue; }
                const s = M.parseSnapshot(r4, code);
                if (s) out.snapshots.push(s);
            }
            const r6 = await link.faultExtended(addr, code);
            if (r6 === undefined) { this.context = null; this.contextKey = null; return null; }
            if (!r6) out.silent.push('extended data');
            else if (nrc(r6) !== null) out.refused.extended = nrc(r6);
            else out.extended = M.parseExtended(r6, code);
            this.context = out;
            return out;
        } catch (e) {
            this.log.warn('fault context ' + hex(addr) + ' ' + code + ': ' + e.message);
            this.context = { at: Date.now(), addr, code, ids: null, snapshots: [], extended: null, refused: {}, silent: [], error: e.message };
            return this.context;
        } finally {
            this.detailBusy = false;
            this.onUpdate();
        }
    }

    cancel() { if (this.link) this.link.cancel(); }
}

module.exports = { FaultScanner, MAX_RECORDS };
