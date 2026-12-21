'use strict';

const mgu = require('./kit/mgu');
const ui = require('./surface');
const { colors, card, text } = ui;
const { fields } = require('./winter-fields');
const { samples, demo: example } = require('./samples');

function create(ctx, redraw) {
    let demo = false, kpa = false, previous = '';
    const store = samples(Date.now), s = store.handlers;
    const watchers = [
        ['de.bmw.infotainment.vehicle.CDS', { statusEngineTemperature: s.engine, statusBattery2: s.battery }],
        ['de.bmw.infrastructure.EnvironmentalInformation', { ExteriorTemperature: s.outside }],
        ['de.bmw.infotainment.vehicle.Vehicle', { statusNewCurrentUnitsStatusExt: s.unit }],
        ['de.bmw.infotainment.vehicle.TPMS', { statusTyreTemperature: s.tyreTemp, statusTyrePressure: s.pressure }]
    ];
    if (ctx.app) watchers.forEach(([name, handlers]) => {
        ctx.signals.watch(name, '1', handlers, ctx.log, { pollMs: 9000 }).catch(() => {});
    });
    const keys = fields.map(f => f[0]).concat(['soc', 'tfl', 'tfr', 'trl', 'trr']);
    const value = id => demo ? example[id] : store.live(id);
    const format = (n, decimals) => n.toFixed(decimals).replace('.', ',');
    function tile(cv, item, i) {
        const [id, label, unit] = item, x = 24 + i * 388, y = 138;
        const n = value(id);
        card(cv, x, y, 372, 112);
        text(cv, label, x + 17, y + 34, 20, colors.dim);
        text(cv, n == null ? '—' : format(n, id === 'battery' ? 1 : 0) + ' ' + unit, x + 16, y + 80, 36, colors.cyan);
        if (id === 'battery' && value('soc') != null) text(cv, 'Заряд ' + value('soc') + '%', x + 171, y + 78, 20, colors.dim);
    }
    return {
        title: 'Зима и состояние',
        status: () => demo ? 'ДЕМОНСТРАЦИЯ · ПРИМЕРЫ ЗАМЕРОВ' : 'Штатные сигналы · прочерк означает отсутствие свежего значения',
        actions: () => [
            { label: demo ? 'Показать BMW' : 'Показать демо', run: () => { demo = !demo; } },
            { label: kpa ? 'Перейти на бар' : 'Перейти на кПа', run: () => { kpa = !kpa; } }
        ],
        tick() {
            const current = keys.map(value).join('|');
            if (current === previous) return false;
            previous = current;
            return true;
        },
        draw(cv) {
            fields.slice(0, 4).forEach((item, index) => tile(cv, item, index));
            fields.slice(4).forEach(([id, label], index) => {
                const x = 24 + index * 388, y = 270, bar = value(id), temp = value('t' + id);
                card(cv, x, y, 372, 145);
                text(cv, label, x + 17, y + 36, 22, colors.dim);
                text(cv, bar == null ? '—' : format(kpa ? bar * 100 : bar, kpa ? 0 : 2) + (kpa ? ' кПа' : ' бар'), x + 16, y + 88, 36, colors.cyan);
                text(cv, temp == null ? 'Температура —' : 'Температура ' + temp + ' °C', x + 17, y + 123, 20, colors.dim);
            });
        }
    };
}

mgu.run({ start: ctx => ui.start(ctx, create) });
module.exports = { create };
