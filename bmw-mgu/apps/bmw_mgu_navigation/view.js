'use strict';

const model = require('./model');

const W = 1600, H = 520;
const PALETTES = {
    night: {
        land: '#17252b', block: '#20343a', park: '#193b35', water: '#143b53',
        edge: '#233039', road: '#4b6269', avenue: '#758589', slow: '#e57754',
        route: '#60d8fc', panel: '#101d24', control: '#233940', border: '#49616a',
        text: '#effbf9', dim: '#b0c7ca', accent: '#6be1e9', marker: '#0a2533'
    },
    day: {
        land: '#e5eceb', block: '#d8e1de', park: '#b5d4bd', water: '#9dcde0',
        edge: '#bbc8c7', road: '#fbfdfc', avenue: '#fff7df', slow: '#a94b26',
        route: '#087da0', panel: '#f9fffd', control: '#e5f1ef', border: '#a3bfbd',
        text: '#152e32', dim: '#3e5b61', accent: '#075872', marker: '#eefcff'
    }
};

const KEYS = [
    'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШ',
    'ЩЪЫЬЭЮЯ0123456789'
];

function button(cv, p, id, label, x, y, w, h, act, selected) {
    cv.roundRect(x, y, w, h, 10, selected ? p.accent : p.control);
    if (!selected) cv.strokeRoundRect(x, y, w, h, 10, 1, p.border);
    cv.text(label, x + w / 2, y + h / 2 + 8, 24, selected ? p.marker : p.text, { font: 'bold', align: 'center' });
    cv.target(x, y, w, h, act, id, 10);
}

function transform(state) {
    return (x, y) => [800 + (x - 800) * state.zoom + state.panX, 260 + (y - 260) * state.zoom + state.panY];
}

function drawMap(cv, state, p) {
    const xy = transform(state);
    const path = points => points.map(v => xy(v[0], v[1]));
    const river = [[845, -510], [802, 0], [815, 118], [823, 220], [832, 307], [840, 395], [858, 545], [955, 1020]];
    cv.clear(p.land);
    [
        [[36, 63], [102, 27], [257, 43], [280, 119], [112, 142], [24, 126]],
        [[183, 368], [405, 368], [432, 423], [394, 504], [148, 482]],
        [[1019, 134], [1144, 97], [1237, 132], [1248, 232], [1058, 234]],
        [[1246, 344], [1490, 331], [1543, 480], [1279, 505]]
    ].forEach(park => cv.fill(path(park), p.park));
    cv.stroke(path(river), 112 * state.zoom, p.edge);
    cv.stroke(path(river), 105 * state.zoom, p.water);

    model.Y.slice(0, -1).forEach((y, row) => model.X.slice(0, -1).forEach((x, col) => {
        if (col === 3) return;
        const height = model.Y[row + 1] - y, width = model.X[col + 1] - x;
        for (let j = 0; j < 2; j++) for (let i = 0; i < 4; i++) {
            const left = x + 24 + i * (width - 44) / 4;
            const top = y + 20 + j * 24 + (col * 5 + i * 7) % 8;
            const pt = xy(left, top);
            cv.roundRect(pt[0], pt[1], (width - 60) * state.zoom / 4, 14 * state.zoom, 3, p.block);
        }
    }));

    model.roads.forEach(road => {
        const a = model.nodes[road.from], b = model.nodes[road.to];
        const points = [xy(a.x, a.y), xy(b.x, b.y)];
        cv.polyline(points, (road.artery ? 16 : 9) * state.zoom, p.edge);
        cv.polyline(points, (road.artery ? 11 : 6) * state.zoom, road.artery ? p.avenue : p.road);
        if (state.traffic && road.delayed) cv.polyline(points, 4 * state.zoom, p.slow);
    });

    [
        ['Садовый квартал', 320, 392], ['Площадь Маяка', 1195, 264],
        ['Тихая улица', 1110, 129], ['Набережная', 975, 474], ['Река', 818, 315]
    ].forEach(label => {
        const at = xy(label[1], label[2]);
        cv.text(label[0], at[0], at[1], 19, p.dim, { align: 'center', font: 'bold' });
    });

    if (state.route) {
        const route = state.route.path.map(id => xy(model.nodes[id].x, model.nodes[id].y));
        cv.stroke(route, 15, p.marker);
        cv.stroke(route, 9, p.route);
        const end = route[route.length - 1];
        cv.circle(end[0], end[1], 13, p.route);
        cv.circle(end[0], end[1], 7, p.marker);
    }
    const at = state.route ? state.route.cues[state.step].node : model.start;
    const own = xy(model.nodes[at].x, model.nodes[at].y);
    cv.circle(own[0], own[1], 19, p.panel);
    cv.fill([[own[0], own[1] - 13], [own[0] + 11, own[1] + 10], [own[0], own[1] + 5], [own[0] - 11, own[1] + 10]], p.accent);
}

function panel(cv, p, x, y, w, h) {
    cv.roundRect(x, y, w, h, 15, p.panel);
    cv.strokeRoundRect(x, y, w, h, 15, 1, p.border);
}

function mapPanel(cv, state, p, action, own) {
    panel(cv, p, 16, 16, 525, 104);
    cv.text('ДЕМО · ВЫМЫШЛЕННАЯ КАРТА', 32, 49, 23, p.accent, { font: 'bold' });
    cv.text(state.notice || (state.traffic ? 'Пробки в симуляции включены' : 'Пробки в симуляции выключены'), 32, 89, 24, p.text);

    if (state.route) {
        const cue = state.route.cues[state.step];
        const next = state.route.cues[state.step + 1];
        panel(cv, p, 1126, 16, 458, 148);
        cv.text(cue.text, 1146, 55, 30, p.text, { font: 'bold' });
        cv.text(state.place.name, 1146, 94, 24, p.dim);
        const trip = (state.route.metres / 1000).toFixed(1).replace('.', ',') + ' км · ' + Math.ceil(state.route.seconds / 60) + ' мин';
        cv.text(next ? trip + ' · ещё ' + (next.distance - cue.distance) + ' м' : trip, 1146, 132, 22, p.accent);
    }
    if (!own) return;
    button(cv, p, 'search', 'Поиск', 16, 449, 125, 53, action.search);
    button(cv, p, 'traffic', 'Пробки', 151, 449, 135, 53, action.traffic, state.traffic);
    button(cv, p, 'theme', state.night ? 'День' : 'Ночь', 296, 449, 112, 53, action.theme);
    if (state.route) {
        button(cv, p, 'step', 'Следующий шаг', 418, 449, 228, 53, action.step);
        button(cv, p, 'clear', 'Сбросить', 656, 449, 137, 53, action.clear);
    }
    button(cv, p, 'centre', 'Центр', 1319, 449, 117, 53, action.centre);
    button(cv, p, 'less', '-', 1446, 449, 64, 53, () => action.zoom(-1));
    button(cv, p, 'more', '+', 1520, 449, 64, 53, () => action.zoom(1));
}

function searchPanel(cv, state, p, action, own) {
    panel(cv, p, 16, 16, 1568, 488);
    cv.text('Поиск по вымышленному городу', 40, 58, 34, p.text, { font: 'bold' });
    cv.text(state.query || 'Название или адрес', 44, 108, 27, state.query ? p.text : p.dim);
    const categories = [['', 'Все'], ['address', 'Адреса'], ['business', 'Организации']];
    if (own) {
        categories.forEach((v, i) => button(cv, p, 'category' + i, v[1], 44 + 194 * i, 126, 179, 46, () => action.category(v[0]), state.kind === v[0]));
        button(cv, p, 'close', 'Карта', 1440, 31, 120, 45, action.map);
    }
    state.results.forEach((place, i) => {
        const y = 95 + i * 58;
        const selected = i === state.selected;
        if (selected) cv.roundRect(844, y, 697, 53, 8, p.control);
        cv.text(place.name, 861, y + 23, 24, p.text, { font: 'bold' });
        cv.text(place.detail, 862, y + 44, 18, p.dim);
        if (own) cv.target(844, y, 697, 53, () => action.select(i), 'place' + i, 8);
    });
    if (!state.results.length) cv.text('Совпадений нет', 856, 119, 26, p.dim);
    if (!own) {
        cv.text('Далее меняет адрес, «Поиск» меняет категорию.', 44, 210, 25, p.dim);
        return;
    }
    // Keep keys comfortably spaced. A hardware key can focus each target.
    const rows = [KEYS[0].slice(0, 13), KEYS[0].slice(13), KEYS[1]];
    rows.forEach((row, i) => Array.from(row).forEach((char, j) => {
        const width = i === 2 ? 41 : 49;
        button(cv, p, 'key' + char, char, 44 + j * (width + 4), 205 + i * 60, width, 51, () => action.key(char));
    }));
    button(cv, p, 'space', 'Пробел', 44, 385, 180, 51, () => action.key(' '));
    button(cv, p, 'erase', 'Стереть', 234, 385, 155, 51, () => action.key(null));
    button(cv, p, 'empty', 'Очистить', 399, 385, 163, 51, () => action.key(false));
}

function draw(cv, state, action) {
    const p = PALETTES[state.night ? 'night' : 'day'];
    drawMap(cv, state, p);
    if (state.searching) searchPanel(cv, state, p, action, cv.own);
    else mapPanel(cv, state, p, action, cv.own);
}

module.exports = { W, H, draw };
