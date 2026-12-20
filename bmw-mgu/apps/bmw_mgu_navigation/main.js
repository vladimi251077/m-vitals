'use strict';

const mgu = require('./kit/mgu');
const model = require('./model');
const view = require('./view');

const SPEED = 'de.bmw.infotainment.vehicle.Vehicle2';

function controller(ctx, draw, speak, now) {
    let fix = null;
    const state = {
        night: ctx.settings.get('palette') !== 'day',
        traffic: true, searching: false, kind: '', query: '', results: [], selected: 0,
        route: null, place: null, step: 0, panX: 0, panY: 0, zoom: 1, notice: ''
    };
    const allowed = () => !ctx.app || model.parked(fix, now());
    const updateResults = () => {
        state.results = model.search(state.query, state.kind);
        state.selected = 0;
    };
    function route(place) {
        state.place = place;
        state.route = model.routeTo(place.node, state.traffic);
        state.step = 0;
        state.searching = false;
        if (state.route) speak(state.route.cues[0].text);
    }
    const action = {
        map() {
            state.searching = false;
            return draw();
        },
        search() {
            if (!allowed()) {
                state.notice = 'Поиск доступен на стоянке';
                return draw();
            }
            state.notice = '';
            if (state.searching) {
                const categories = ['', 'address', 'business'];
                return action.category(categories[(categories.indexOf(state.kind) + 1) % categories.length]);
            }
            updateResults();
            state.searching = true;
            return draw();
        },
        category(kind) {
            if (!allowed()) return action.map();
            state.kind = kind;
            updateResults();
            return draw();
        },
        key(char) {
            if (!allowed()) return action.map();
            if (char === false) state.query = '';
            else if (char === null) state.query = state.query.slice(0, -1);
            else if (state.query.length < 48) state.query += char;
            updateResults();
            return draw();
        },
        select(index) {
            if (!allowed()) return action.map();
            const place = state.results[index];
            if (place) route(place);
            return draw();
        },
        next() {
            if (!state.searching) return action.step();
            state.selected = Math.min(state.selected + 1, Math.max(state.results.length - 1, 0));
            return draw();
        },
        prev() {
            if (!state.searching) return action.clear();
            state.selected = Math.max(0, state.selected - 1);
            return draw();
        },
        confirm() {
            if (state.searching) return action.select(state.selected);
            return state.route ? action.step() : action.search();
        },
        clear() {
            state.route = null;
            state.place = null;
            state.step = 0;
            return draw();
        },
        theme() {
            state.night = !state.night;
            ctx.settings.set('palette', state.night ? 'night' : 'day');
            return draw();
        },
        traffic() {
            state.traffic = !state.traffic;
            if (state.route) route(state.place);
            return draw();
        },
        step() {
            if (!state.route || state.step >= state.route.cues.length - 1) return draw();
            state.step++;
            speak(state.route.cues[state.step].text);
            return draw();
        },
        centre() {
            state.panX = 0;
            state.panY = 0;
            state.zoom = 1;
            return draw();
        },
        zoom(direction) {
            state.zoom = Math.max(0.75, Math.min(1.75, state.zoom + direction * 0.25));
            return draw();
        }
    };
    return {
        state, action,
        speed(rawSpeed) { fix = { rawSpeed, at: now() }; },
        tick() {
            if (state.searching && !allowed()) {
                state.searching = false;
                state.notice = 'Поиск доступен на стоянке';
                return true;
            }
            return false;
        }
    };
}

function start(ctx) {
    let drag, redraw = false;
    const session = controller(ctx, render, text => ctx.log.info('Demo guidance: ' + text), Date.now);
    const { state, action } = session;
    function render() {
        redraw = false;
        session.tick();
        const cv = ctx.canvas(view.W, view.H);
        view.draw(cv, state, action);
        return ctx.ui.image('MAIN_GFX', cv);
    }
    ctx.settings.onChange(key => {
        if (key === 'palette') {
            state.night = ctx.settings.get('palette') !== 'day';
            render();
        }
    });
    const buttons = {
        BTN_MAP: action.map, BTN_SEARCH: action.search, BTN_PREV: action.prev,
        BTN_NEXT: action.next, BTN_SELECT: action.confirm, BTN_THEME: action.theme
    };
    Object.keys(buttons).forEach(id => ctx.ui.onClick(id, buttons[id]));
    if (ctx.app) {
        // This subscription is only for the parked search lock. The position is simulated.
        ctx.signals.watch(SPEED, '1', {
            statusCarSpeed2: value => session.speed(value && value.speedVehicleCentreOfGravity)
        }, ctx.log, { pollMs: 2000 }).catch(() => ctx.log.warn('Скорость недоступна. Поиск закрыт.'));
    }
    ctx.onTouch((phase, x, y) => {
        if (phase === 1) {
            if (state.searching || y < 175 || y >= 437) return false;
            drag = { x, y, panX: state.panX, panY: state.panY };
            return true;
        }
        if (!drag) return false;
        state.panX = Math.max(-780, Math.min(780, drag.panX + x - drag.x));
        state.panY = Math.max(-360, Math.min(360, drag.panY + y - drag.y));
        redraw = true;
        if (phase === 3) drag = null;
        return true;
    });
    ctx.onLayout(() => { redraw = true; });
    ctx.loop('MAIN', 4, () => {
        if (session.tick() || redraw) return render();
    });
    return render();
}

mgu.run({ start });
module.exports = { controller };
