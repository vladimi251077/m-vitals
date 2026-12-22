'use strict';
/*
 * parking-cam - the car's camera in the instrument cluster while its own
 * parking / 360 view is open, without fighting that view for the camera.
 *
 * The stock parking view asks the camera unit for its picture; this tool
 * only JOINS the same stream as an extra receiver (the camera unit's AVB
 * stream media_transport.avb_streaming.1) and decodes the camera it wants.
 * Because the cluster and the HUD together hold at most two videos, the
 * tool first asks Waze on cluster to take its cluster map down (its HUD map
 * stays) and puts it back when the camera is gone.
 *
 * Root on the MGU, Node 8, no dependencies.
 *
 *   node parking-cam.js probe [--camera rear|front] [--seconds 12]
 *       Checks, while the car's parking view is open (sit in R with the
 *       360 view up), whether the camera unit's stream carries that camera
 *       while the stock view is using it. Writes the whole frames to
 *       /dev/shm/mgu-video-parkingcam-<camera> and prints the camera's own
 *       stats at the end. Touches neither Waze nor the cluster.
 *
 *   node parking-cam.js run
 *       The service: watches the selector and XView3D's parking view and,
 *       while the car shows its parking view, takes the Waze cluster map
 *       down, puts the camera in the cluster's map area (passive: it never
 *       asks the camera unit for anything) and restores Waze when done.
 *
 * Env: PARKINGCAM_CAMCLUSTER, PARKINGCAM_HMICTL, PARKINGCAM_WAZE_CTL,
 *      PARKINGCAM_CAMERA (rear|front), PARKINGCAM_RECT, PARKINGCAM_FPS,
 *      PARKINGCAM_START_WAIT_MS, PARKINGCAM_RETRY_MS, PARKINGCAM_TICK_MS.
 */
const net = require('net');
const fs = require('fs');
const { spawn } = require('child_process');

const CAMCLUSTER = process.env.PARKINGCAM_CAMCLUSTER || '/var/opt/iteriodev-turnview/current/mgu-camcluster';
const HMICTL = process.env.PARKINGCAM_HMICTL || '/var/opt/iteriodev-turnview/current/hmictl';
const WAZE_CTL = process.env.PARKINGCAM_WAZE_CTL || '/dev/shm/waze-on-cluster/ctl.sock';
const CAMERA = process.env.PARKINGCAM_CAMERA || 'rear';
const RECT = process.env.PARKINGCAM_RECT || '1088x480@0,0';
const FPS = +process.env.PARKINGCAM_FPS || 15;
const START_WAIT_MS = +process.env.PARKINGCAM_START_WAIT_MS || 4000;
const RETRY_MS = +process.env.PARKINGCAM_RETRY_MS || 20000;
const TICK_MS = +process.env.PARKINGCAM_TICK_MS || 500;
// XView3D applications that mean the car's camera view is open; the rear camera is the picture for these
const PARKING_APPS = [1, 3, 20, 60];                 // TOPREARVIEW, RFK, OFFROAD, REMOTE360
const VEHICLE_INFO = 0x1536, XVIEW3D = 0x3003;

function log() {
    const a = Array.prototype.slice.call(arguments);
    a.unshift(new Date().toISOString());
    console.log.apply(console, a);
}
function byte(hex, i) { const v = parseInt(hex.slice(i * 2, i * 2 + 2), 16); return isFinite(v) ? v : null; }
/* "ev 0x1536 0x8004 02" -> { svc, ev, hex }, else null */
function parseEvent(line) {
    const m = /^ev 0x([0-9a-f]+) 0x([0-9a-f]+)\s*(.*)$/i.exec(String(line || ''));
    return m ? { svc: parseInt(m[1], 16), ev: parseInt(m[2], 16), hex: (m[3] || '').trim() } : null;
}
function parkingApp(app) { return PARKING_APPS.indexOf(app) >= 0; }
/* the probe's verdict, from mgu-camcluster's own stats */
function verdictOf(cam, picked, decoded, units) {
    if (picked > 0) return 'PASS: ' + cam + ' pictures present (picked ' + picked + ', decoded ' + decoded + ', access units ' + units + ')';
    if (decoded > 0) return 'NO PICTURES: decoded ' + decoded + ' but picked 0: the stream has no ' + cam + ' tag while the car\'s view is open';
    if (units > 0) return 'NO DECODE: access units ' + units + ', decoded 0';
    return 'NO STREAM: nothing arrived (the car\'s view may use another stream, or the video is protected)';
}

/* ---------------- the car's signals (hmictl serve, as root) ---------------- */
let hmi = null, hmiOut = '';
let reverse = false, xviewApp = null;

function runChild(bin, args) { return /\.js$/.test(bin) ? spawn(process.execPath, [bin].concat(args)) : spawn(bin, args); }

function hmiStart() {
    if (hmi) return;
    try { hmi = runChild(HMICTL, ['serve']); }
    catch (e) { log('hmictl: ' + e.message); hmi = null; return; }
    hmi.on('error', (e) => log('hmictl: ' + e.message));
    hmi.stdin.on('error', () => {});
    hmi.stdout.setEncoding('utf8');
    hmi.stdout.on('data', (d) => {
        hmiOut += d;
        for (let n; (n = hmiOut.indexOf('\n')) >= 0; hmiOut = hmiOut.slice(n + 1)) hmiLine(hmiOut.slice(0, n).replace(/\r$/, ''));
    });
    hmi.on('close', (code) => { log('hmictl ended (' + code + ')'); hmi = null; setTimeout(hmiStart, 2000); });
    ['sub 0x1536 1 1 4 0x8004', 'sub 0x1536 1 1 7 0x8007', 'sub 0x3003 1 1 1 0x8009'].forEach((l) => hmi.stdin.write(l + '\n'));
    log('hmictl: subscribed (gear 0x8004/0x8007, XView3D 0x8009)');
}
function hmiLine(line) {
    const e = parseEvent(line);
    if (!e) return;
    if (e.svc === VEHICLE_INFO && (e.ev === 0x8004 || e.ev === 0x8007)) {
        const v = byte(e.hex, 0);
        const on = v === 2;                          // 0x8004: StatusGearSelectionDrive R = 2; 0x8007: RUECKWAERTSGANG = 2
        if (on !== reverse) { reverse = on; log((e.ev === 0x8004 ? 'gear' : 'reverse signal') + ': ' + v + (on ? ' (R)' : '')); evaluate(); }
    } else if (e.svc === XVIEW3D && e.ev === 0x8009) {
        xviewApp = byte(e.hex, 0);
        log('xview: application ' + xviewApp + (parkingApp(xviewApp) ? ' (the car\'s camera view)' : '') + ' mode ' + byte(e.hex, 1) + ' perspective ' + byte(e.hex, 2));
        evaluate();
    }
}

/* ---------------- the Waze map (its cluster part, the HUD stays) ---------------- */
function wazeOne(cmd, waitAck, cb) {
    let s, done = false, buf = '', last = null, timer;
    function finish(err, st) {
        if (done) return; done = true; clearTimeout(timer);
        try { s.destroy(); } catch (e) { /* gone */ }
        cb(err || null, st || null);
    }
    try { s = net.connect(WAZE_CTL); } catch (e) { return finish(e); }
    timer = setTimeout(() => finish(null, last), 1200);
    s.setEncoding('utf8');
    s.on('connect', () => { if (cmd) s.write(JSON.stringify(cmd) + '\n'); });
    s.on('data', (d) => {
        buf += d;
        for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
            let o = null;
            try { o = JSON.parse(buf.slice(0, n)); } catch (e) { continue; }
            if (o && o.ev === 'status') {
                last = o;
                if (cmd && waitAck && String(o.cluster) === String(cmd.on)) finish(null, o);
            }
        }
    });
    s.on('error', (e) => finish(e));
    s.on('close', () => finish(null, last));
}
function wazeCluster(on, cb) { wazeOne({ cmd: 'cluster', on: on ? '1' : '0' }, true, cb); }

/* ---------------- the camera picture in the cluster ---------------- */
let phase = 'idle';                                  // idle | starting | on | stopping
let session = null;                                  // { proc, ready, clusterWasOn, timer }
let cooldownUntil = 0;

function camArgs(extra) {
    return ['--camera', CAMERA, '--target', 'map', '--rect', RECT, '--fps', String(FPS), '--control', 'stdin'].concat(extra || []);
}
function want() { return parkingApp(xviewApp) || (reverse && xviewApp === null); }

function camLine(line) {
    if (!line || !session) return;
    const st = /^video (idle|waiting|decoding|stalled|off|refused)$/.exec(line);
    if (st) {
        if (st[1] === 'decoding') session.ready = true;
        if (st[1] === 'refused') { log('camera refused: the cluster has no room (another video holds it)'); end('refused'); }
        else log('camera: ' + st[1]);
    } else if (/^rect full/.test(line)) log('camera: ' + line);
    else if (/error|failed|no camera|not there/i.test(line)) log('camcluster: ' + line);
}
function begin() {
    if (phase !== 'idle' || Date.now() < cooldownUntil) return;
    phase = 'starting';
    log('start: checking the Waze map');
    wazeOne(null, false, (err, st) => {
        if (phase !== 'starting') return;
        if (err && err.code !== 'ENOENT') { log('start: Waze control not usable (' + err.message + '): leaving the map alone'); return fail(); }
        if (!st) log('start: Waze map not answering: taking the camera slot as it is');
        const clusterWasOn = !!st && String(st.cluster) === '1';
        const go = () => {
            if (phase !== 'starting') return;
            let p;
            try { p = runChild(CAMCLUSTER, camArgs()); }
            catch (e) { log('start: camcluster: ' + e.message); if (clusterWasOn) wazeCluster(true, () => {}); return fail(); }
            session = { proc: p, ready: false, clusterWasOn: clusterWasOn, timer: null };
            phase = 'on';
            let out = '';
            p.stdout.setEncoding('utf8');
            p.stdout.on('data', (d) => { out += d; for (let n; (n = out.indexOf('\n')) >= 0; out = out.slice(n + 1)) camLine(out.slice(0, n).replace(/\r$/, '')); });
            p.stderr.setEncoding('utf8');
            p.stderr.on('data', (d) => { String(d).split(/\r?\n/).forEach((l) => { if (l) log('camcluster: ' + l); }); });
            p.on('error', (e) => log('camcluster: ' + e.message));
            p.on('close', (code) => {
                log('camcluster ended (' + code + ')');
                if (session && session.proc === p) { const s = session; session = null; if (phase === 'on') { phase = 'idle'; restore(s); } }
            });
            session.timer = setTimeout(() => { if (phase === 'on' && session && !session.ready) { log('start: no camera picture in ' + START_WAIT_MS + ' ms'); end('timeout'); } }, START_WAIT_MS);
            log('camera: ' + CAMERA + ' on the cluster map' + (clusterWasOn ? ' (Waze cluster map down, HUD stays)' : ''));
            if (!want()) end('the parking view ended');
        };
        if (clusterWasOn) {
            wazeCluster(false, (e2, st2) => {
                if (e2) log('waze cluster off: ' + e2.message);
                else log('waze: cluster map off (cluster ' + (st2 && st2.cluster) + ', hud ' + (st2 && st2.hud) + ')');
                setTimeout(go, 500);
            });
        } else go();
    });
}
function fail() { phase = 'idle'; cooldownUntil = Date.now() + RETRY_MS; evaluate(); }
function end(why) {
    if (phase !== 'on' || !session) return;
    const s = session; session = null; phase = 'stopping';
    if (s.timer) clearTimeout(s.timer);
    log('stop: ' + why);
    if (why === 'refused' || why === 'timeout') cooldownUntil = Date.now() + RETRY_MS;
    try { if (s.proc) { s.proc.stdin.end(); setTimeout(() => { try { s.proc.kill('SIGTERM'); } catch (e) { /* gone */ } }, 400); } } catch (e) { /* gone */ }
    setTimeout(() => { restore(s); phase = 'idle'; evaluate(); }, 1200);
}
function restore(s) {
    if (!s || !s.clusterWasOn) return;
    wazeCluster(true, (e) => { if (e) log('waze cluster back: ' + e.message); else log('waze: cluster map back on'); });
}
function evaluate() {
    if (want() && phase === 'idle') begin();
    else if (!want() && phase === 'on') end('the parking view ended');
}

/* ---------------- probe: is the camera in the stream the car asks for? ---------------- */
function probe(opts) {
    const cam = opts.camera || CAMERA, secs = opts.seconds || 12;
    const hu = '/dev/shm/mgu-video-parkingcam-' + cam;
    if (!fs.existsSync(CAMCLUSTER)) { console.log('no ' + CAMCLUSTER); return 1; }
    console.log('probe: ' + cam + ', ' + secs + ' s; sit in R with the car\'s 360/parking view open');
    const p = runChild(CAMCLUSTER, camArgs(['--hu', hu, '-v']));
    let out = '', picked = 0, decoded = 0, units = 0, stopped = '';
    const lines = [];
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { out += d; for (let n; (n = out.indexOf('\n')) >= 0; out = out.slice(n + 1)) take(out.slice(0, n).replace(/\r$/, '')); });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (d) => { String(d).split(/\r?\n/).forEach((l) => { if (l) take('stderr: ' + l); }); });
    function take(line) {
        if (!line) return;
        lines.push(line); if (lines.length > 40) lines.shift();
        let m = /access units (\d+)/.exec(line); if (m) units = Math.max(units, +m[1]);
        m = /decoded (\d+)/.exec(line); if (m) decoded = Math.max(decoded, +m[1]);
        m = /picked (\d+)/.exec(line); if (m) picked = Math.max(picked, +m[1]);
        if (/^stopped:/.test(line)) stopped = line;
    }
    try { p.stdin.write('video off\nhu on\n'); } catch (e) { /* gone */ }
    let done = false;
    function finish() {
        if (done) return; done = true;
        console.log('--- last lines ---');
        lines.forEach((l) => console.log('  ' + l));
        console.log('--- verdict ---');
        console.log(verdictOf(cam, picked, decoded, units));
        if (stopped) console.log('camera stats: ' + stopped);
        try { fs.unlinkSync(hu); } catch (e) { /* none */ }
        process.exit(picked > 0 ? 0 : 1);
    }
    setTimeout(() => { try { p.stdin.end(); } catch (e) { /* gone */ } }, secs * 1000);
    p.on('close', finish);
    p.on('error', (e) => { console.log('probe: ' + e.message); finish(); });
    setTimeout(finish, (secs + 4) * 1000);
    return 0;
}

/* ---------------- run ---------------- */
function run() {
    log('parking-cam: camera ' + CAMERA + ', rect ' + RECT + ', fps ' + FPS);
    log('parking-cam: camcluster ' + CAMCLUSTER + ' (' + (fs.existsSync(CAMCLUSTER) ? 'found' : 'MISSING') + '), hmictl ' + HMICTL + ' (' + (fs.existsSync(HMICTL) ? 'found' : 'MISSING') + ')');
    hmiStart();
    setInterval(evaluate, TICK_MS);
    const quit = () => { if (phase === 'on') end('shutting down'); setTimeout(() => process.exit(0), 2000); };
    process.on('SIGTERM', quit);
    process.on('SIGINT', quit);
}

if (require.main === module) {
    const argv = process.argv.slice(2), opts = { mode: argv[0] || 'probe' };
    for (let i = 1; i < argv.length; i++) {
        if (argv[i] === '--camera') opts.camera = argv[++i];
        else if (argv[i] === '--seconds') opts.seconds = +argv[++i];
    }
    if (opts.mode === 'probe') { const r = probe(opts); if (r) process.exit(r); }
    else if (opts.mode === 'run') run();
    else { console.log('usage: node parking-cam.js probe [--camera rear|front] [--seconds N] | run'); process.exit(2); }
}

module.exports = { parseEvent, byte, parkingApp, verdictOf, PARKING_APPS };
