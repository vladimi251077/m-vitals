'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const records = require('./service-records');

const validKm = km => km === null || records.validNum(km, 2000000, true);
const stamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const limit = 2 * 1024 * 1024;
const id = () => crypto.randomBytes(12).toString('hex');
const initial = () => ({ version: 1, service: records.empty(), trips: [], open: null });

function validate(s) {
    if (!s || s.version !== 1 || !Array.isArray(s.trips) || s.trips.length > 2000) throw Error('Формат журнала');
    const trips = s.trips.map(t => {
        if (!t || !stamp(t.from) || !stamp(t.to) || t.to < t.from || !validKm(t.startKm) || !validKm(t.endKm)) throw Error('Формат поездки');
        return { from: t.from, to: t.to, startKm: t.startKm, endKm: t.endKm };
    });
    const o = s.open;
    if (o !== null && (!o || !stamp(o.from) || !validKm(o.startKm))) throw Error('Формат открытой поездки');
    return { version: 1, service: records.validateState(s.service), trips, open: o && { from: o.from, startKm: o.startKm } };
}

function atomic(file, data) {
    if (Buffer.byteLength(data) > limit) throw Error('Лимит файла журнала');
    const tmp = file + '.' + id() + '.tmp';
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
        try {
            fs.writeFileSync(fd, data, 'utf8');
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        fs.renameSync(tmp, file);
    } finally { try { fs.unlinkSync(tmp); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
}

function load(file) {
    try {
        if (fs.statSync(file).size > limit) throw Error('Лимит файла журнала');
        return fs.readFileSync(file, 'utf8');
    } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
    }
}

function journal(dir) {
    const file = path.join(dir, 'journal.json');
    let data = null, raw, readError = false;
    try {
        raw = load(file);
        data = raw === null ? initial() : validate(JSON.parse(raw));
    } catch (e) { readError = true; }
    return {
        data: () => data,
        readError: () => readError,
        save(next) {
            if (readError || load(file) !== raw) throw Error('Доступ к журналу потерян');
            const clean = validate(next);
            const serialized = JSON.stringify(clean, null, 2) + '\n';
            atomic(file, serialized);
            raw = serialized;
            data = clean;
        },
        backup() {
            if (readError || load(file) !== raw) throw Error('Доступ к журналу потерян');
            atomic(path.join(dir, 'journal-copy.json'), JSON.stringify(data, null, 2) + '\n');
        }
    };
}

function maintenance(category, km, months, intervalKm) {
    const date = records.today();
    const e = { id: id(), title: category, category, date, odo: km, cost: null, parts: '', shop: '', notes: '',
        nextDate: null, nextKm: null, revisions: [] };
    if (months > 0) {
        e.intervalMonths = months;
        e.nextDate = records.dateAfterMonths(date, months);
    }
    if (intervalKm > 0 && km !== null && km + intervalKm <= 2000000) {
        e.intervalKm = intervalKm;
        e.nextKm = km + intervalKm;
    }
    return records.validateEntry(e);
}

function tripDistance(trip) {
    return trip.startKm !== null && trip.endKm !== null && trip.endKm >= trip.startKm ? trip.endKm - trip.startKm : null;
}

module.exports = { journal, maintenance, tripDistance };
