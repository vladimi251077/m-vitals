'use strict';
/* Checks for Parking Cam: the event/state parsing, the probe verdict and the tool package itself. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const P = require('../parking-cam/parking-cam.js');

/* --- mgu-camcluster/hmictl event lines --- */
assert.deepStrictEqual(P.parseEvent('ev 0x1536 0x8004 02'), { svc: 0x1536, ev: 0x8004, hex: '02' });
assert.deepStrictEqual(P.parseEvent('ev 0x3003 0x8009 030b01'), { svc: 0x3003, ev: 0x8009, hex: '030b01' });
assert.strictEqual(P.parseEvent('ok'), null);
assert.strictEqual(P.parseEvent(''), null);

/* --- the payload bytes --- */
assert.strictEqual(P.byte('02', 0), 2);
assert.strictEqual(P.byte('0280', 1), 128);
assert.strictEqual(P.byte('', 0), null);
assert.strictEqual(P.byte('zz', 0), null);

/* --- which XView3D applications mean "the car's camera view is open" --- */
[1, 3, 20, 60].forEach((a) => assert.strictEqual(P.parkingApp(a), true, 'application ' + a));
[0, 2, 50, 51, 52, 255].forEach((a) => assert.strictEqual(P.parkingApp(a), false, 'application ' + a));

/* --- the probe's verdict --- */
assert.ok(/^PASS: rear pictures present/.test(P.verdictOf('rear', 3, 50, 60)));
assert.ok(/^NO PICTURES: decoded 50 but picked 0/.test(P.verdictOf('rear', 0, 50, 60)));
assert.ok(/^NO DECODE: access units 60, decoded 0/.test(P.verdictOf('rear', 0, 0, 60)));
assert.ok(/^NO STREAM/.test(P.verdictOf('rear', 0, 0, 0)));

/* --- the Store tool package --- */
const dir = path.join(__dirname, '..', 'parking-cam');
const comp = JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8'));
assert.strictEqual(comp.id, 'parking-cam');
assert.strictEqual(comp.kind, 'tool');
assert.ok(/^\d+\.\d+\.\d+$/.test(comp.version), 'version ' + comp.version);
assert.strictEqual(comp.mguHmi.length, 1);
assert.strictEqual(comp.mguHmi[0], 'ID7');
assert.ok(comp.requires && comp.requires['iteriodev-turnview'], 'requires iteriodev-turnview');
assert.ok(comp.units && comp.units.length === 1, 'one unit');
comp.files.forEach((f) => assert.ok(fs.existsSync(path.join(dir, f.path)), 'file ' + f.path));
const unit = fs.readFileSync(path.join(dir, comp.units[0].name), 'utf8');
assert.ok(unit.indexOf('/usr/bin/node /var/opt/parking-cam/current/parking-cam.js run') >= 0, 'unit runs the tool');
assert.ok(unit.indexOf('After=vsomeipd.service') >= 0, 'unit order');
assert.ok(fs.existsSync(path.join(dir, 'README.md')), 'README');

console.log('PASS: parking-cam: event parsing, XView parking states, probe verdicts and the Store tool package');
