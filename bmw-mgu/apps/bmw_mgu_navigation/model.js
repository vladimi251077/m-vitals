'use strict';

// Coordinates and travel times describe a fictional city. Distances are in metres.
const X = [105, 300, 490, 695, 920, 1170, 1390];
const Y = [66, 154, 246, 342, 438];
const nodes = [];
const roads = [];
const id = (row, column) => row * X.length + column;
const point = (row, column) => nodes[id(row, column)];
Y.forEach((y, row) => X.forEach((x, col) => {
    nodes.push({
        x: x + ((row * 19 + col * 7) % 35) - 17,
        y: y + ((col * 13 + row * 7) % 21) - 10
    });
}));

function road(from, to, artery, delayed) {
    const a = nodes[from], b = nodes[to];
    const metres = Math.round(Math.hypot(a.x - b.x, a.y - b.y) * 3);
    roads.push({ from, to, artery, delayed, metres, seconds: metres / (artery ? 12 : 9) });
}

Y.forEach((y, row) => X.forEach((x, col) => {
    if (col < X.length - 1 && (col !== 3 || row === 0 || row === 2 || row === 4)) {
        road(id(row, col), id(row, col + 1), row % 2 === 0, row === 2 && col >= 2 && col <= 4);
    }
    if (row < Y.length - 1) road(id(row, col), id(row + 1, col), col === 0 || col === 6, false);
}));

const start = id(2, 1);
const places = [
    { name: 'Площадь Маяка', detail: 'Площадь Маяка, 1', node: id(2, 5), kind: 'address' },
    { name: 'Кофейня Ориентир', detail: 'Тихая улица, 8', node: id(1, 5), kind: 'business' },
    { name: 'Набережная, 24', detail: 'Набережная, 24', node: id(4, 4), kind: 'address' },
    { name: 'Музей Маяка', detail: 'Площадь Маяка, 6', node: id(0, 5), kind: 'business' },
    { name: 'Зарядная станция Восток', detail: 'Восточная улица, 11', node: id(3, 6), kind: 'business' },
    { name: 'Садовая улица, 12', detail: 'Садовая улица, 12', node: id(4, 2), kind: 'address' }
];

function normalize(text) {
    return text.toLowerCase().replace(/ё/g, 'е').trim();
}

function search(query, kind) {
    const words = normalize(query).split(/\s+/).filter(Boolean);
    return places.filter(place => {
        const label = normalize(place.name + ' ' + place.detail);
        return (!kind || kind === place.kind) && words.every(word => label.indexOf(word) >= 0);
    });
}

function routeTo(destination, traffic) {
    const distance = nodes.map(() => Infinity);
    const previous = [];
    const open = nodes.map((node, i) => i);
    distance[start] = 0;
    while (open.length) {
        open.sort((a, b) => distance[b] - distance[a]);
        const at = open.pop();
        if (at === destination) break;
        roads.forEach(edge => {
            if (at !== edge.from && at !== edge.to) return;
            const next = at === edge.from ? edge.to : edge.from;
            const candidate = distance[at] + edge.seconds * (traffic && edge.delayed ? 6 : 1);
            if (candidate < distance[next]) {
                distance[next] = candidate;
                previous[next] = { at, edge };
            }
        });
    }
    const path = [destination], edges = [];
    let node = destination;
    while (node !== start && previous[node]) {
        edges.unshift(previous[node].edge);
        node = previous[node].at;
        path.unshift(node);
    }
    if (node !== start) return null;
    const cues = [{ node: start, distance: 0, text: 'Продолжайте прямо', direction: 'straight' }];
    let metres = 0;
    edges.forEach((edge, index) => {
        metres += edge.metres;
        if (index + 2 >= path.length) return;
        const a = nodes[path[index]], b = nodes[path[index + 1]], c = nodes[path[index + 2]];
        const dx = b.x - a.x, dy = b.y - a.y, ex = c.x - b.x, ey = c.y - b.y;
        const angle = Math.atan2(dx * ey - dy * ex, dx * ex + dy * ey);
        if (Math.abs(angle) < Math.PI / 4) return;
        const left = angle < 0;
        cues.push({ node: path[index + 1], distance: metres, text: left ? 'Поверните налево' : 'Поверните направо', direction: left ? 'left' : 'right' });
    });
    cues.push({ node: destination, distance: metres, text: 'Вы прибыли', direction: 'finish' });
    return { path, edges, cues, metres, seconds: Math.round(distance[destination]) };
}

function parked(fix, now) {
    return !!fix && fix.at <= now && now - fix.at <= 5000 && fix.rawSpeed === 0;
}

module.exports = { X, Y, nodes, roads, start, places, point, search, routeTo, parked };
