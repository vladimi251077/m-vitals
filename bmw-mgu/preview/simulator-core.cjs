'use strict';

const fs = require('fs');

async function startSimulator(headUnit, stage, dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    let frame = null, revision = 0, focus = 0, guidance = '', guidanceRevision = 0;
    const log = {
        info(message) {
            const prefix = 'Demo guidance: ';
            if (message.startsWith(prefix)) {
                guidance = message.slice(prefix.length);
                guidanceRevision++;
            }
        },
        warn: console.warn,
        error: console.error,
        debug() {}
    };
    const hu = headUnit(stage, {
        dataDir, log, fresh: true,
        image(_name, image) {
            frame = Buffer.isBuffer(image) ? image : image.png();
            revision++;
        }
    });
    // Let the real app draw its renderer buttons while keeping the emulator's image output in PNG.
    const canvas = hu.ctx.canvas;
    hu.ctx.canvas = (w, h) => {
        const cv = canvas(w, h);
        cv.own = true;
        return cv;
    };
    hu.start();
    await hu.loopFn();

    const targets = () => hu.display.pageTargets || [];
    const focused = () => targets().find(t => t.key === focus) || targets()[0];
    function select(target) {
        focus = target.key;
        const before = targets().map(t => t.key).join(' ');
        return Promise.resolve(target.run()).then(() => {
            if (targets().map(t => t.key).join(' ') !== before) focus = 0;
        });
    }

    function hit(x, y) {
        return targets().find(t => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h);
    }
    const coords = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1600 && y >= 0 && y <= 520;

    return {
        image: () => frame,
        snapshot() {
            const target = focused();
            const rect = target && { x: target.x, y: target.y, w: target.w, h: target.h };
            return { revision, focus: rect, focusKey: target && target.key, guidance, guidanceRevision };
        },
        async input(input) {
            if (!input || typeof input !== 'object') return false;
            const { type, x, y, endX, endY } = input;
            if (type === 'turn') {
                const list = targets();
                if (!list.length || (input.delta !== 1 && input.delta !== -1)) return false;
                const index = Math.max(0, list.indexOf(focused()));
                focus = list[(index + input.delta + list.length) % list.length].key;
            } else if (type === 'press') {
                const target = focused();
                if (!target) return false;
                await select(target);
            } else if (type === 'tap' && coords(x, y)) {
                const target = hit(x, y);
                if (!target) return false;
                await select(target);
            } else if (type === 'drag' && coords(x, y) && coords(endX, endY)) {
                if (!hu.display.onTouch(1, x, y)) return false;
                hu.display.onTouch(2, endX, endY);
                hu.display.onTouch(3, endX, endY);
                await hu.loopFn();
            } else return false;
            return true;
        }
    };
}

module.exports = { startSimulator };
