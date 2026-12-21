'use strict';
/**
 * link.js - the ONLY door from Pulse Diagnostics to the car's diagnostic transport.
 *
 * Everything that leaves the head unit passes check() first. The allow-list is deliberately tiny:
 *
 *   0x22 <DID>...        ReadDataByIdentifier: 1..8 identifiers, one control unit.
 *   0x22 F1 50           the same to all units (functional 0xDF): which units are present.
 *   0x01 <PID>           OBD current data: exactly one PID, one control unit.
 *   0x19 02 <mask>       ReadDTCInformation: fault memory scan (one unit, or functional 0xDF).
 *   0x19 03              snapshot record numbers (one unit).
 *   0x19 04 <code3> <r>  one snapshot record (one unit).
 *   0x19 06 <code3> FF   extended data (one unit).
 *
 * There is NO generic send() in the public API. Session changes, resets, clearing fault memory,
 * security access, writes, I/O control, routines, downloads and coding are rejected in check()
 * before the transport is touched - and the app has no code that even asks for them.
 *
 * The underlying Diag object is private (WeakMap): app code cannot reach its send/functional/physical
 * methods. Requests are serialised with a 25 ms gap; a unit that missed silentAfter requests in a row
 * is skipped until wake(); busy units get a one-second pause; the Diag sleep guard prevents any
 * traffic while the car is parked or the head unit is off.
 */
const { Diag, hex, ALL, NRC, parseDtcReply } = require('./kit/diag');

const LINKS = new WeakMap();                 // ReadOnlyLink -> private Diag
const MAX_DIDS = 8;
const DTC = 0x19;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const READ_SERVICES = Object.freeze(Object.assign(Object.create(null), { 0x22: 'ReadDataByIdentifier', 0x01: 'OBD current data', 0x19: 'ReadDTCInformation' }));
const DTC_SUBS = Object.freeze(Object.assign(Object.create(null), { 0x02: 'reportDTCByStatusMask', 0x03: 'reportDTCSnapshotIdentification', 0x04: 'reportDTCSnapshotRecordByDTCNumber', 0x06: 'reportDTCExtDataRecordByDTCNumber' }));

const byte = (b) => Number.isInteger(b) && b >= 0 && b <= 0xFF;
const show = (n) => (Number.isInteger(n) ? hex(n) : String(n));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** True only for a fixed, read-only request. Throws for anything else. Exported for the audit tests. */
function check(target, sid, data, functional) {
    if (!Array.isArray(data) || !data.every(byte)) throw new Error('read-only: bad request bytes');
    if (!byte(target)) throw new Error('read-only: bad address ' + show(target));
    if (typeof functional !== 'boolean') throw new Error('read-only: bad request kind');
    if (functional !== (target === ALL)) throw new Error('read-only: 0xDF only as a functional request');
    if (!byte(sid) || !own(READ_SERVICES, sid)) throw new Error('read-only: service ' + show(sid) + ' is not allowed');

    if (sid === 0x22) {
        if (data.length < 2 || data.length > 2 * MAX_DIDS || data.length % 2) throw new Error('read-only: 22 takes 1 to ' + MAX_DIDS + ' identifiers');
        if (functional && !(data.length === 2 && data[0] === 0xF1 && data[1] === 0x50)) throw new Error('read-only: only 22 F1 50 may go to all units');
        return true;
    }
    if (sid === 0x01) {
        if (functional) throw new Error('read-only: OBD 01 is asked from one unit only');
        if (data.length !== 1) throw new Error('read-only: 01 takes exactly one PID');
        return true;
    }
    // 0x19 ReadDTCInformation: only the read-only sub-functions we use
    const sub = data[0];
    if (!byte(sub) || !own(DTC_SUBS, sub)) throw new Error('read-only: 19 ' + show(sub || 0) + ' is not allowed');
    if (sub === 0x02) {
        if (data.length !== 2) throw new Error('read-only: 19 02 takes one status mask');
        return true;
    }
    if (functional) throw new Error('read-only: 19 ' + show(sub) + ' is asked from one unit only');
    if (sub === 0x03) {
        if (data.length !== 1) throw new Error('read-only: 19 03 takes no arguments');
        return true;
    }
    if (data.length !== 5) throw new Error('read-only: 19 ' + show(sub) + ' takes a DTC and a record');
    if (sub === 0x06 && data[4] !== 0xFF) throw new Error('read-only: 19 06 asks for all records (FF) only');
    return true;
}

/** Hex DTC (six digits) -> three bytes; throws for anything else. */
function codeBytes(code) {
    const s = String(code || '').toUpperCase();
    if (!/^[0-9A-F]{6}$/.test(s)) throw new Error('bad DTC ' + code);
    const n = parseInt(s, 16);
    return [(n >> 16) & 0xFF, (n >> 8) & 0xFF, n & 0xFF];
}

class ReadOnlyLink {
    constructor(signals, log, opts) {
        const diag = new Diag(signals, log);
        diag.quiet = true;
        diag.busyMs = (opts && opts.busyMs) || 100;
        diag.busyLog = false;
        LINKS.set(this, diag);
        this.log = log;
        this.gapMs = (opts && opts.gapMs) || 25;
        this.silentAfter = (opts && opts.silentAfter) || 5;
        this.misses = {};
        this.stats = { sent: 0, replies: 0, missed: 0, silent: 0, blocked: 0, ms: 0, timed: 0 };
        this.chain = Promise.resolve();
        this.next = 0;
        this.gen = 0;
    }

    async init() { await LINKS.get(this).init(); return this; }
    get ready() { return !!LINKS.get(this).p; }
    get available() { return LINKS.get(this).available; }
    get error() { return LINKS.get(this).error; }
    get busyCount() { return LINKS.get(this).busy; }

    silent(target) { return (this.misses[target] || 0) >= this.silentAfter; }
    wake(target) { if (target === undefined) this.misses = {}; else delete this.misses[target]; }
    cancel() { this.gen++; }

    /**
     * Low-level, still checked: used only by the fixed methods below. Kept for the test harness;
     * app code never calls this with its own service or bytes.
     */
    physical(target, sid, data, timeoutMs, accept) {
        const d = Array.isArray(data) ? data.slice() : data;
        try { check(target, sid, d, false); } catch (e) { return this.blocked(e); }
        if (this.silent(target)) return Promise.resolve(null);
        return this.queue(async () => {
            this.stats.sent++;
            const t0 = Date.now();
            const uds = await LINKS.get(this).physical(target, sid, d, timeoutMs || 1500, accept);
            if (uds) { this.stats.ms += Date.now() - t0; this.stats.timed++; }
            if (!uds) {
                this.stats.missed++;
                this.misses[target] = (this.misses[target] || 0) + 1;
                if (this.silent(target)) { this.stats.silent++; this.log.info('unit ' + hex(target) + ': no answer ' + this.silentAfter + ' times in a row - skipped until woken'); }
                return null;
            }
            this.misses[target] = 0;
            this.stats.replies++;
            if (uds[0] === 0x7F && uds[2] === 0x21) this.next = Math.max(this.next, Date.now() + 1000);
            return uds;
        });
    }

    read(target, did, timeoutMs) { return this.readMany(target, [did], timeoutMs); }

    readMany(target, dids, timeoutMs) {
        const data = [];
        (dids || []).slice(0, MAX_DIDS).forEach((did) => data.push((did >> 8) & 0xFF, did & 0xFF));
        return this.physical(target, 0x22, data, timeoutMs,
            (u) => (u[0] === 0x62 && dids.indexOf((u[1] << 8) | u[2]) >= 0) || (u[0] === 0x7F && u[1] === 0x22));
    }

    /** OBD service 01, one PID, one unit. Reply: 41 <pid> <data...>, or 7F 01 xx, or null. */
    obd(target, pid, timeoutMs) {
        if (!byte(pid)) return this.blocked(new Error('read-only: bad PID ' + show(pid)));
        return this.physical(target, 0x01, [pid], timeoutMs || 1500,
            (u) => (u[0] === 0x41 && u[1] === pid) || (u[0] === 0x7F && u[1] === 0x01));
    }

    /** 22 F1 50 to all units: Map(address -> SGBD index as 6 hex digits, '' when the unit refused). */
    discover(opts) {
        const d = [0xF1, 0x50];
        try { check(ALL, 0x22, d, true); } catch (e) { return this.blocked(e); }
        return this.queue(async () => {
            this.stats.sent++;
            const replies = await LINKS.get(this).functional(0x22, d, Object.assign({ idleMs: 3000, maxMs: 15000 }, opts));
            const out = new Map();
            replies.forEach((u, addr) => {
                out.set(addr, u[0] === 0x62 && u[1] === 0xF1 && u[2] === 0x50 && u.length >= 6 ? hex(((u[3] << 16) | (u[4] << 8) | u[5]) >>> 0, 6) : '');
            });
            this.stats.replies += out.size;
            return out;
        });
    }

    /**
     * Fault memory scan: UDS 19 02 <mask> to every unit at once. Resolves Map(address -> parseDtcReply
     * result { ok, nrc, dtcs:[{code,status}] }). Read-only: no 19 04 / 14 / anything else is sent.
     */
    scanFaults(mask, opts) {
        const m = byte(mask) ? mask : 0xFF;
        const params = [0x02, m];
        try { check(ALL, DTC, params, true); } catch (e) { return this.blocked(e); }
        return this.queue(async () => {
            this.stats.sent++;
            const replies = await LINKS.get(this).functional(DTC, params, Object.assign({ idleMs: 3000, maxMs: 20000 }, opts));
            const out = new Map();
            replies.forEach((u, addr) => {
                const p = parseDtcReply(u, params);
                out.set(addr, p);
            });
            this.stats.replies += replies.size;
            return out;
        });
    }

    /** 19 03: snapshot record numbers kept for a DTC (filtered by the parser in the app). */
    faultIds(target, code, timeoutMs) {
        const data = [0x03];
        try { check(target, DTC, data, false); codeBytes(code); } catch (e) { return this.blocked(e); }
        return this.physical(target, DTC, data, timeoutMs || 3000,
            (u) => (u[0] === 0x59 && u[1] === 0x03) || (u[0] === 0x7F && u[1] === DTC));
    }

    /** 19 04 <code3> <record>: one snapshot record. */
    faultSnapshot(target, code, record, timeoutMs) {
        let data;
        try { data = [0x04].concat(codeBytes(code), [record & 0xFF]); check(target, DTC, data, false); } catch (e) { return this.blocked(e); }
        const b = codeBytes(code), same = (u) => u[2] === b[0] && u[3] === b[1] && u[4] === b[2];
        return this.physical(target, DTC, data, timeoutMs || 3000,
            (u) => (u[0] === 0x59 && u[1] === 0x04 && same(u)) || (u[0] === 0x7F && u[1] === DTC));
    }

    /** 19 06 <code3> FF: all extended data records for a DTC, as the unit sends them. */
    faultExtended(target, code, timeoutMs) {
        let data;
        try { data = [0x06].concat(codeBytes(code), [0xFF]); check(target, DTC, data, false); } catch (e) { return this.blocked(e); }
        const b = codeBytes(code), same = (u) => u[2] === b[0] && u[3] === b[1] && u[4] === b[2];
        return this.physical(target, DTC, data, timeoutMs || 3000,
            (u) => (u[0] === 0x59 && u[1] === 0x06 && same(u)) || (u[0] === 0x7F && u[1] === DTC));
    }

    blocked(e) {
        this.stats.blocked++;
        this.log.error('blocked a diagnostic request: ' + e.message);
        return Promise.reject(e);
    }

    queue(fn) {
        const gen = this.gen;
        const run = async () => {
            if (gen !== this.gen) return undefined;
            const wait = Math.max(0, this.next - Date.now());
            if (wait) await sleep(wait);
            if (gen !== this.gen) return undefined;
            try { return await fn(); } finally { this.next = Math.max(this.next, Date.now() + this.gapMs); }
        };
        const p = this.chain.then(run, run);
        this.chain = p.catch(() => {});
        return p;
    }
}

module.exports = { ReadOnlyLink, check, READ_SERVICES, DTC_SUBS, MAX_DIDS, NRC };
