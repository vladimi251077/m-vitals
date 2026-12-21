'use strict';

const W = 1600, H = 520;
const colors = { bg: '#10151d', card: '#172332', border: '#345066', text: '#edf5ff', dim: '#afc3d6', cyan: '#6bd6fb', blue: '#2455c0' };

function card(cv, x, y, w, h) {
    cv.roundRect(x, y, w, h, 14, colors.card);
    cv.strokeRoundRect(x, y, w, h, 14, 1, colors.border);
}

function text(cv, value, x, y, size, color, options) {
    cv.text(value, x, y, size, color || colors.text, options || {});
}

function start(ctx, create) {
    const app = create(ctx, redraw);
    const { ui } = ctx;
    function activate(index) {
        return Promise.resolve(app.actions()[index].run()).then(redraw);
    }
    function redraw() {
        const cv = ctx.canvas(W, H);
        cv.clear(colors.bg);
        cv.fillRect(22, 24, 42, 5, colors.blue);
        cv.fillRect(64, 24, 20, 5, '#d15570');
        text(cv, app.title, 22, 70, 32, colors.text, { font: 'bold' });
        text(cv, app.status(), 24, 107, 22, colors.dim);
        app.draw(cv);
        if (cv.own) {
            const actions = app.actions();
            const width = Math.floor((W - 48 - (actions.length - 1) * 12) / actions.length);
            actions.forEach((action, index) => {
                const x = 24 + index * (width + 12);
                card(cv, x, 450, width, 54);
                text(cv, action.label, x + width / 2, 486, 23, colors.text, { align: 'center', font: 'bold' });
                cv.target(x, 450, width, 54, () => activate(index), 'local-action-' + index, 14);
            });
        }
        return ui.image('MAIN_GFX', cv);
    }
    app.actions().forEach((_, index) => ui.onClick('BTN_' + (index + 1), () => activate(index)));
    ctx.onLayout(redraw);
    ctx.loop('MAIN', 2, () => { if (app.tick && app.tick()) return redraw(); });
    return redraw();
}

module.exports = { colors, card, text, start };
