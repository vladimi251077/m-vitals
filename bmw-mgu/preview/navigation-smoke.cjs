'use strict';

const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const model = require('../apps/bmw_mgu_navigation/model');
const { startSimulator } = require('./simulator-core.cjs');

async function main() {
    const root = path.resolve(__dirname, '../..');
    const stub = require(path.resolve(process.argv[2], 'kit/tools/hu-stub.js'));
    const out = path.resolve(process.argv[3] || path.join(root, 'dist/navigation-check'));
    const normal = model.routeTo(model.places[0].node, false);
    const traffic = model.routeTo(model.places[0].node, true);
    assert.ok(normal.edges.some(edge => edge.delayed));
    assert.ok(traffic.edges.every(edge => !edge.delayed));
    assert.ok(traffic.metres > normal.metres);
    assert.equal(model.search('для несуществующего адреса', '').length, 0);
    assert.ok(model.search('музей', 'business').some(p => p.name === 'Музей Маяка'));
    assert.ok(model.search('набережная 24', 'address').some(p => p.node === model.places[2].node));
    assert.ok(model.parked({ at: 1000, rawSpeed: 0 }, 5900));
    for (const fix of [null, { at: 1000, rawSpeed: 0 }, { at: 6005, rawSpeed: 0 }, { at: 6000, rawSpeed: 65535 }, { at: 6000, rawSpeed: 80 }]) {
        assert.ok(!model.parked(fix, 6001));
    }

    const sim = await startSimulator(stub.headUnit, path.join(root, 'dist/bmw_mgu_navigation'), out);
    const shots = name => fs.writeFileSync(path.join(out, name + '.png'), sim.image());
    const tap = async (x, y) => assert.ok(await sim.input({ type: 'tap', x, y }));
    assert.ok(sim.image().subarray(1, 4).equals(Buffer.from('PNG')));
    assert.equal(sim.snapshot().focusKey, 'search');
    assert.ok(await sim.input({ type: 'press' })); // knob selects Search
    assert.equal(sim.snapshot().focusKey, 'category0');
    assert.ok(await sim.input({ type: 'turn', delta: 1 }));
    assert.equal(sim.snapshot().focusKey, 'category1');
    assert.ok(await sim.input({ type: 'press' })); // knob selects Addresses
    await tap(865, 111); // touchscreen chooses Lighthouse Square
    assert.equal(sim.snapshot().guidance, 'Продолжайте прямо');
    shots('route-night');
    await tap(455, 474);
    assert.equal(sim.snapshot().guidance, 'Поверните направо');
    await tap(455, 474);
    await tap(455, 474);
    assert.equal(sim.snapshot().guidance, 'Вы прибыли');
    const dark = sim.image();
    await tap(340, 475);
    assert.ok(!dark.equals(sim.image()));
    shots('route-day');
    const before = sim.image();
    assert.ok(await sim.input({ type: 'drag', x: 760, y: 205, endX: 900, endY: 235 }));
    assert.ok(!before.equals(sim.image()));
    await tap(60, 474);
    await tap(440, 150); // organizations
    await tap(54, 287); // Russian letter М
    shots('search');
    await tap(865, 110);
    assert.equal(sim.snapshot().guidance, 'Продолжайте прямо');
}

main().then(() => {
    process.stdout.write('Navigation smoke test passed: traffic, search, controller, touch, pan, theme, guidance and the parked condition.\n',
        () => process.exit(0));
}, error => {
    console.error(error);
    process.exit(1);
});
