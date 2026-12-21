'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { client } = require('../apps/bmw_mgu_hud_pro/carplay');
const projection = require('../apps/bmw_mgu_hud_pro/hud-projection-model');

const flush = () => new Promise(resolve => setImmediate(resolve));
const fieldActive = 'projectedGuidanceActive';
const fieldProvider = 'guidingProvider';

function fakeSignals() {
    const listeners = new Map(), calls = [];
    let response, deferred = null;
    return {
        listeners, calls,
        feed(field, value) { listeners.get(field).handler(value); },
        answer(next) { response = next; },
        defer() { deferred = {}; return value => deferred.resolve(value); },
        async watch(_iface, _instance, handlers) {
            const field = Object.keys(handlers)[0];
            const sub = { available: true, handler: handlers[field], shutdown() { sub.closed = true; } };
            listeners.set(field, sub);
            return sub;
        },
        async proxy(iface, instance) { return { iface, instance }; },
        async call(proxy, name, request, timeout) {
            calls.push([proxy, name, request, timeout]);
            if (deferred && !deferred.resolve) return new Promise(resolve => { deferred.resolve = resolve; });
            return response;
        }
    };
}

function reply(distance, direction = 'RIGHT', unreliable = false) {
    return { GuidanceEventListError: 'NO_ERROR', viewContent: [{ eventsInView: [
        { intersection: { direction, formattedDistance: { distance, unit: 'METER' }, unreliable } }
    ] }] };
}

async function sourceTest() {
    let time = 100;
    const signals = fakeSignals();
    const source = client(signals, () => time);
    source.open();
    await flush();
    assert.equal(source.view().code, 'waiting_active');
    await source.poll();
    assert.equal(signals.calls.length, 0);
    signals.feed(fieldActive, true);
    signals.feed(fieldProvider, 'ANDROID_AUTO');
    assert.equal(source.view().code, 'other_provider');
    await source.poll();
    assert.equal(signals.calls.length, 0);
    signals.feed(fieldProvider, 'CAR_PLAY');
    signals.answer(reply('350'));
    await source.poll();
    assert.equal(source.view().code, 'ready');
    assert.equal(source.view().turn.dir, 'RIGHT');
    assert.equal(source.view().turn.dist, '350');
    assert.equal(signals.calls[0][1], 'queryContent');
    assert.equal(signals.calls[0][3], 900);
    time += 3001;
    assert.equal(source.view().code, 'stale');
    assert.equal(source.view().turn, undefined);
    signals.answer(reply('60', 'LEFT', true));
    await source.poll();
    assert.equal(source.view().turn, undefined);
    time += 1000;
    const resolve = signals.defer();
    const pending = source.poll();
    await flush();
    await source.poll();
    assert.equal(signals.calls.length, 3);
    signals.feed(fieldActive, false);
    signals.feed(fieldActive, true);
    resolve(reply('60', 'LEFT'));
    await pending;
    assert.equal(source.view().turn, undefined);
    time += 1000;
    signals.answer(reply('180', 'LEFT'));
    await source.poll();
    assert.equal(source.view().turn.dir, 'LEFT');
    signals.listeners.get(fieldProvider).available = false;
    assert.equal(source.view().code, 'provider_unavailable');
    assert.equal(source.view().turn, undefined);
    signals.listeners.get(fieldProvider).available = true;
    assert.equal(source.view().turn, undefined);
    source.close();
    await flush();
    assert.ok([...signals.listeners.values()].every(s => s.closed));
    await source.poll();
    assert.equal(signals.calls.length, 4);
    console.log('PASS CarPlay ownership, read-only transport, TTL, invalid data, route change and closing');
}

async function screenTest(upstream, stage, out) {
    const { headUnit } = require(path.resolve(upstream, 'kit/tools/hu-stub.js'));
    fs.mkdirSync(out, { recursive: true });
    const signals = fakeSignals();
    let frame;
    const quiet = { info() {}, warn() {}, error: console.error, debug() {} };
    const hu = headUnit(path.resolve(stage), {
        dataDir: path.resolve(out), log: quiet, fresh: true,
        image(_name, image) { frame = Buffer.isBuffer(image) ? image : image.png(); }
    });
    hu.ctx.app = {};
    hu.ctx.signals = signals;
    hu.ctx.ui.isVisible = () => true;
    const canvas = hu.ctx.canvas;
    hu.ctx.canvas = (w, h) => {
        const cv = canvas(w, h);
        cv.own = true;
        return cv;
    };
    hu.start();
    await flush();
    await hu.loopFn();
    const before = frame;
    signals.feed(fieldActive, true);
    signals.feed(fieldProvider, 1);
    signals.answer(reply('350'));
    await hu.loopFn();
    await flush();
    await hu.loopFn();
    assert.ok(!frame.equals(before));
    fs.writeFileSync(path.join(out, 'carplay-fixture.png'), frame);
    const live = frame;
    signals.feed(fieldActive, false);
    await hu.loopFn();
    assert.ok(!frame.equals(live));
    await hu.handlers.BTN_2();
    fs.writeFileSync(path.join(out, 'demo.png'), frame);
    await hu.handlers.BTN_1();
    await flush();
    assert.ok(frame.subarray(1, 4).equals(Buffer.from('PNG')));
    console.log('PASS iDrive screen with a CarPlay fixture, route stop and independent demo');
}

function projectionTest(){
 const d={source:'CarPlay',active:true,reliable:true,at:1,turn:{kind:'turn',dir:'RIGHT',dist:'350',unit:'m',road:'<Road>'}};
 const frame=projection.render(d,1000);
 assert.ok(frame.includes('350 м')&&frame.includes('&lt;Road&gt;')&&frame.includes('<path'));
 assert.ok(!frame.includes('<rect')&&!frame.includes('<image')&&!frame.includes('data:image')&&!frame.includes('ДЕМО'));
 assert.ok(!projection.render(d,3002).includes('<path'));
 assert.ok(!projection.render({...d,reliable:false},1000).includes('<path'));
 assert.ok(!projection.render({...d,active:false},1000).includes('<path'));
 assert.ok(!projection.render({...d,source:'unknown'},1000).includes('<path'));
 assert.ok(!projection.render({...d,turn:{...d.turn,dir:'UNKNOWN'}},1000).includes('<path'));
 assert.ok(!projection.render({...d,traffic:['jam'],lanes:[{direction:'RIGHT',recommended:true}]},1000).includes('#ff696a'));
 assert.ok(projection.render({...d,source:'demo',trafficConfirmed:true,traffic:['jam'],lanesConfirmed:true,lanes:[{direction:'RIGHT',recommended:true}]},1000).includes('ДЕМО'));
 assert.ok(projection.render({...d,trafficConfirmed:true,traffic:['jam']},1000).includes('#ff696a'));
 console.log('PASS transparent projection, freshness, explicit source, data validation and no mirrored pixels');
}
async function main() {
    await sourceTest();
    projectionTest();
    if (process.argv.length > 4) await screenTest(...process.argv.slice(2));
}

main().then(() => process.stdout.write('HUD Pro offline checks complete.\n', () => process.exit(0)),
    error => { console.error(error); process.exit(1); });
