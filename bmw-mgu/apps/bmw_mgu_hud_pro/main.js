'use strict';

const mgu = require('./kit/mgu');
const { routes, frames } = require('./hud-fixtures');
const ui = require('./surface');
const carplay = require('./carplay');
const { colors, text } = ui;
const palette = { green: '#67dba2', yellow: '#ffc15b', red: '#ff777c' };
const routeKeys = Object.keys(routes);
const paths = {
    right: [[0, 94], [0, 60], [0, 20], [55, 20]],
    left: [[0, 94], [0, 60], [0, 20], [-55, 20]],
    round: [[0, 94], [0, 61], [-27, 38], [-16, 13], [14, 13], [47, 1]],
    fork: [[0, 94], [0, 58], [18, 30], [49, 5]],
    lanes: [[0, 94], [0, 58], [34, 41], [53, 26]],
    returnLeft: [[0, 94], [0, 23], [-16, 5], [-38, 5], [-54, 23], [-54, 69]],
    returnRight: [[0, 94], [0, 23], [16, 5], [38, 5], [54, 23], [54, 69]],
    traffic: [[0, 94], [0, 60], [0, 26], [0, 0]],
    missing: [[0, 94], [0, 60], [0, 26], [0, 0]]
};

function arrow(cv, x, y, points, ink, k) {
    const shape = points.map(pt => [x + pt[0] * k, y + pt[1] * k]);
    cv.polyline(shape, Math.max(2, 7 * k), ink);
    const end = shape[shape.length - 1], prev = shape[shape.length - 2];
    const a = Math.atan2(end[1] - prev[1], end[0] - prev[0]);
    [-0.65, 0.65].forEach(angle => {
        cv.line(end[0], end[1], end[0] - 25 * k * Math.cos(a + angle),
            end[1] - 25 * k * Math.sin(a + angle), Math.max(2, 7 * k), ink);
    });
}

function drawTraffic(cv, shape, traffic) {
    const points = shape.map(pt => [1030 + pt[0], 322 + pt[1]]);
    for (let i = 1; i < points.length; i++) {
        const index = Math.min(2, Math.floor(3 * (i - 1) / (points.length - 1)));
        cv.polyline([points[i - 1], points[i]], 7, palette[traffic[index]] || colors.border);
    }
}

const distanceUnits = { m: 'м', km: 'км', mi: 'ми', yd: 'ярд', ft: 'фт' };

function liveCue(turn) {
    if (!turn || !distanceUnits[turn.unit] || !/^\d[\d .,]{0,13}$/.test(turn.dist || '')) return null;
    let label = 'Манёвр CarPlay', shape = null;
    const dir = turn.dir || '';
    if (turn.kind === 'roundabout') {
        label = turn.exit > 0 ? 'Круговое движение · съезд ' + turn.exit : 'Круговое движение';
    } else if (turn.kind === 'destination') {
        label = turn.flag === false ? 'Промежуточная точка' : 'Пункт назначения';
    } else if (turn.kind === 'turn' && /^UTURN_(LEFT|RIGHT)$/.test(dir)) {
        label = 'Разворот';
        shape = /LEFT$/.test(dir) ? paths.returnLeft : paths.returnRight;
    } else if (['turn', 'branch', 'keep', 'lanechange'].includes(turn.kind)) {
        if (/(^|_)LEFT$/.test(dir)) {
            label = turn.kind === 'lanechange' ? 'Перестроение влево' :
                turn.kind === 'branch' || turn.kind === 'keep' ? 'Держись левее' : 'Налево';
            shape = paths.left;
        } else if (/(^|_)RIGHT$/.test(dir)) {
            label = turn.kind === 'lanechange' ? 'Перестроение вправо' :
                turn.kind === 'branch' || turn.kind === 'keep' ? 'Держись правее' : 'Направо';
            shape = paths.right;
        } else if (dir === 'STRAIGHT_ON' || /_STRAIGHT$/.test(dir)) {
            label = 'Прямо';
            shape = paths.traffic;
        }
    }
    return { label, shape, distance: turn.dist + ' ' + distanceUnits[turn.unit] };
}

function create(ctx) {
    let demo = false, shown = true, scenario = 0, index = 0;
    let visible = ctx.ui.isVisible('MAIN'), last = '';
    const source = carplay.client(ctx.signals, carplay.monotonic);
    function sync() {
        if (ctx.app && visible && shown && !demo) source.open();
        else source.close();
    }
    ctx.ui.onVisible((name, value) => {
        if (name !== 'MAIN') return;
        visible = value === true;
        sync();
    });
    sync();
    const active = () => demo && shown && frames[index] > 0;
    return {
        title: 'HUD Pro · CarPlay',
        status: () => (demo ? 'ДЕМОНСТРАЦИЯ · СИНТЕТИЧЕСКИЙ МАРШРУТ' : 'CarPlay · проверка совместимости') + '  ·  Экран iDrive',
        actions: () => [
            { label: demo ? 'Режим CarPlay' : 'Запустить демо', run: () => { demo = !demo; index = 0; shown = true; sync(); } },
            { label: 'Сценарий демо', run: () => { if (demo) { scenario = (scenario + 1) % routeKeys.length; index = 0; } } },
            { label: 'Следующий шаг', run: () => { if (active()) index++; } },
            { label: shown ? 'Скрыть' : 'Показать', run: () => { shown = !shown; sync(); } },
            { label: 'Сброс демо', run: () => { if (demo) { scenario = 0; index = 0; shown = true; } } }
        ],
        tick() {
            source.poll();
            const v = source.view();
            const turn = v.turn;
            const next = turn ? [v.status, turn.kind, turn.dir, turn.exit, turn.flag, turn.dist, turn.unit].join('|') : v.status;
            if (next === last) return false;
            last = next;
            return !demo;
        },
        draw(cv) {
            if (!demo) {
                const v = source.view(), cue = liveCue(v.turn);
                if (!shown || !cue) {
                    text(cv, !shown ? 'Подсказка скрыта' : v.turn ? 'Жду пригодный манёвр от CarPlay' : v.status, 24, 272, 42);
                    return;
                }
                if (cue.shape) arrow(cv, 360, 165, cue.shape, colors.cyan, 1.8);
                text(cv, cue.distance, 530, 237, 64, colors.text, { font: 'bold' });
                text(cv, cue.label, 536, 291, 36);
                return;
            }
            if (!active()) {
                text(cv, shown ? 'Маршрут завершён' : 'Подсказка скрыта', 24, 272, 42);
                return;
            }
            const key = routeKeys[scenario], sample = routes[key];
            arrow(cv, 360, 165, paths[key], colors.cyan, 1.8);
            text(cv, frames[index] + ' м', 530, 237, 64, colors.text, { font: 'bold' });
            text(cv, sample.name, 536, 291, 36);
            text(cv, sample.street, 537, 331, 23, colors.dim);
            if (sample.lanes) {
                const lanePaths = { '↑': paths.traffic, '↱': paths.right, '↰': paths.left, '↗': paths.fork };
                sample.lanes.forEach((symbol, i) => {
                    const x = 1005 + i * 95;
                    const color = i === sample.lane ? colors.cyan : colors.dim;
                    cv.strokeRoundRect(x - 34, 194, 69, 92, 9, 2, color);
                    arrow(cv, x, 214, lanePaths[symbol], color, 0.49);
                });
            } else text(cv, 'Нет данных о полосах', 971, 242, 25, colors.dim);
            drawTraffic(cv, paths[key], sample.traffic);
            text(cv, sample.traffic.some(Boolean) ? 'Участок маршрута · демо' : 'Трафик неизвестен', 1140, 382, 22, colors.dim);
        }
    };
}

mgu.run({ start: ctx => {
    for (let i = 1; i <= 5; i++) ctx.hideButton('BTN_' + i);
    return ui.start(ctx, create);
} });
module.exports = { create, liveCue };
