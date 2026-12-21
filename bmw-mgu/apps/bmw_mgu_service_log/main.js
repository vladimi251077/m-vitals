'use strict';

const mgu = require('./kit/mgu');
const ui = require('./surface');
const { Diag, parseDtcReply } = require('./kit/diag');
const { components } = require('./service-records');
const { journal, maintenance, tripDistance } = require('./journal');
const { speedGuard, reader } = require('./diagnostic');
const { colors, card, text } = ui;
const pageNames = ['Обслуживание', 'Поездки', 'Память DME'];

function create(ctx, redraw) {
    let page = 0, group = 0, notice = '', confirmation = '', codes = null, reading = false, odo = null, previous = '';
    const book = journal(ctx.dataDir), guard = speedGuard(Date.now);
    const diagnostics = reader(guard, () => {
        const link = new Diag(ctx.signals, ctx.log);
        link.quiet = true;
        return link.init();
    }, parseDtcReply);
    const validOdo = () => odo && Date.now() >= odo.at && Date.now() - odo.at <= 15000 ? odo.value : null;
    if (ctx.app) {
        ctx.signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
            statusCarSpeed2: v => guard.receive(v && v.speedVehicleCentreOfGravity)
        }, ctx.log, { pollMs: 1000 }).catch(() => {});
        ctx.signals.watch('de.bmw.infotainment.KombiIF', '1', {
            statusRangeTankStatus: v => {
                const km = v && v.mileageKilometre;
                odo = Number.isInteger(km) && km >= 0 && km <= 2000000 ? { value: km, at: Date.now() } : null;
            }
        }, ctx.log, { pollMs: 7000 }).catch(() => {});
    }

    function save() {
        const data = book.data();
        if (!confirmation || !data || !guard.current()) {
            notice = 'Для записи журнала нужна подтверждённая стоянка.';
            confirmation = '';
            return;
        }
        try {
            const km = validOdo();
            if (page === 0) {
                const entry = maintenance(components[group], km, ctx.settings.get('intervalMonths'), ctx.settings.get('intervalKm'));
                const service = Object.assign({}, data.service, {
                    entries: [entry].concat(data.service.entries),
                    km: km === null ? data.service.km : km,
                    kmDate: km === null ? data.service.kmDate : entry.date
                });
                book.save(Object.assign({}, data, { service }));
            } else if (page === 1) {
                const trip = data.open;
                const now = Date.now();
                if (trip) book.save(Object.assign({}, data, {
                    open: null, trips: [{ from: trip.from, to: now, startKm: trip.startKm, endKm: km }].concat(data.trips)
                }));
                else book.save(Object.assign({}, data, { open: { from: now, startKm: km } }));
            }
            notice = 'Журнал сохранён в приложении.';
        } catch (e) { notice = 'Не удалось сохранить журнал.'; }
        confirmation = '';
    }

    async function read() {
        if (reading) return;
        codes = null;
        reading = true;
        notice = 'Чтение памяти DME…';
        redraw();
        const data = await diagnostics();
        codes = data.status === 'ok' ? data.codes : null;
        notice = data.status === 'ok' ? 'Записей в DME: ' + codes.length :
            data.status === 'moving' ? 'Сначала подтвердите стоянку: свежие 0 км/ч.' : 'Память DME недоступна.';
        reading = false;
    }

    function status() {
        const km = validOdo();
        return pageNames[page] + '  ·  Пробег ' + (km === null ? '—' : km + ' км') + '  ·  ' +
            (guard.current() ? 'Подтверждена нулевая скорость' : 'Стоянка не подтверждена');
    }

    function drawService(cv, data) {
        const entries = data.service.entries.filter(entry => entry.category === components[group]).slice(0, 3);
        text(cv, components[group], 48, 177, 32, colors.cyan);
        if (!entries.length) text(cv, 'Записей нет', 48, 246, 30, colors.dim);
        entries.forEach((entry, i) => {
            const y = 235 + i * 58;
            text(cv, entry.date + ' · ' + (entry.odo === null ? 'пробег —' : entry.odo + ' км'), 48, y, 27);
            const next = [entry.nextDate, entry.nextKm === null ? '' : entry.nextKm + ' км'].filter(Boolean).join(' · ');
            text(cv, next ? 'Личный интервал до ' + next : 'Личный интервал не задан', 640, y, 23, colors.dim);
        });
    }

    function drawTrips(cv, data) {
        text(cv, data.open ? 'Идёт запись поездки' : 'Начните или завершите поездку на стоянке', 48, 177, 30, colors.cyan);
        data.trips.slice(0, 3).forEach((trip, i) => {
            const km = tripDistance(trip);
            const elapsed = Math.floor((trip.to - trip.from) / 60000);
            text(cv, new Date(trip.from).toISOString().slice(0, 10) + ' · ' + (elapsed ? elapsed + ' мин' : 'менее минуты') + ' · ' +
                (km === null ? 'расстояние —' : km + ' км'), 48, 238 + i * 48, 26);
        });
    }

    return {
        title: 'Журнал ТО и поездок',
        status,
        actions: () => [
            { label: 'Раздел', run: () => { page = (page + 1) % pageNames.length; confirmation = ''; notice = ''; } },
            { label: 'Категория', run: () => { if (!page) { group = (group + 1) % components.length; confirmation = ''; } } },
            { label: page === 2 ? 'Читать DME' : 'Подготовить', run: () => {
                if (page === 2) return read();
                const data = book.data();
                if (guard.current() && data) confirmation = page === 0 ? 'Добавить ТО · ' + components[group] : data.open ? 'Завершить поездку' : 'Начать поездку';
                else notice = 'Журнал доступен для записи на подтверждённой стоянке.';
            } },
            { label: 'Подтвердить', run: () => { if (page < 2) save(); } },
            { label: 'Копия JSON', run: () => {
                if (!guard.current()) { notice = 'Копия доступна на стоянке.'; return; }
                try { book.backup(); notice = 'Создана локальная копия journal-copy.json'; }
                catch (e) { notice = 'Локальная копия недоступна.'; }
            } }
        ],
        tick() {
            if (!guard.current()) {
                confirmation = '';
                codes = null;
            }
            const next = status() + confirmation;
            if (next === previous) return false;
            previous = next;
            return true;
        },
        draw(cv) {
            card(cv, 24, 132, 1552, 252);
            const data = book.data();
            if (page === 2) {
                text(cv, 'Двигатель · чтение по запросу на стоянке', 48, 177, 30, colors.cyan);
                if (codes) codes.slice(0, 4).forEach((dtc, i) => text(cv, dtc.code, 48, 216 + i * 38, 24));
                else text(cv, 'Нет показаний памяти DME', 48, 250, 28, colors.dim);
            } else if (!data) text(cv, 'Журнал недоступен. Исходный файл сохранён.', 48, 193, 26, colors.dim);
            else if (!page) drawService(cv, data);
            else drawTrips(cv, data);
            text(cv, confirmation || notice, 32, 426, 24, colors.cyan);
        }
    };
}

mgu.run({ start: ctx => ui.start(ctx, create) });
module.exports = { create };
