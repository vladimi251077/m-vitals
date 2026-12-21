'use strict';

const mgu = require('./kit/mgu');
const { routes, frames } = require('./hud-fixtures');
const ui = require('./surface');
const { colors, text } = ui;
const palette = { green: '#67dba2', yellow: '#ffc15b', red: '#ff777c' };
const routeKeys = Object.keys(routes);
const paths = {
    right: [[0, 94], [0, 60], [0, 20], [55, 20]],
    left: [[0, 94], [0, 60], [0, 20], [-55, 20]],
    round: [[0, 94], [0, 61], [-27, 38], [-16, 13], [14, 13], [47, 1]],
    fork: [[0, 94], [0, 58], [18, 30], [49, 5]],
    lanes: [[0, 94], [0, 58], [34, 41], [53, 26]],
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

function create() {
    let demo = false, shown = true, scenario = 0, index = 0;
    const active = () => demo && shown && frames[index] > 0;
    return {
        title: 'HUD Pro',
        status: () => (demo ? 'ДЕМОНСТРАЦИЯ · СИНТЕТИЧЕСКИЙ МАРШРУТ' : 'Маршрутный источник для G05 недоступен') + '  ·  Экран iDrive',
        actions: () => [
            { label: demo ? 'Реальный источник' : 'Запустить демо', run: () => { demo = !demo; index = 0; shown = true; } },
            { label: 'Сценарий', run: () => { if (demo) { scenario = (scenario + 1) % routeKeys.length; index = 0; } } },
            { label: 'Следующий шаг', run: () => { if (active()) index++; } },
            { label: shown ? 'Скрыть' : 'Показать', run: () => { shown = !shown; } },
            { label: 'Сброс', run: () => { scenario = 0; index = 0; shown = true; } }
        ],
        draw(cv) {
            if (!active()) {
                text(cv, !demo ? 'Данных маршрута нет' : shown ? 'Маршрут завершён' : 'Подсказка скрыта', 24, 272, 42);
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

mgu.run({ start: ctx => ui.start(ctx, create) });
module.exports = { create };
