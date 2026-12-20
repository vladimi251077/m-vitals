'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { startSimulator } = require('./simulator-core.cjs');

const args = process.argv.slice(2);
const sdkCheckout = args[0];
const port = Number(args[1] || 8079);
if (!sdkCheckout || !Number.isInteger(port) || port < 1024 || port > 65535) {
    console.error('Usage: node bmw-mgu/preview/simulate-navigation.cjs <iDrive7-Apps-checkout> [port]');
    process.exit(2);
}
const { headUnit } = require(path.resolve(sdkCheckout, 'kit/tools/hu-stub.js'));
const root = path.resolve(__dirname, '../..');
const stage = path.join(root, 'dist', 'bmw_mgu_navigation');
const data = path.join(root, 'dist', 'navigation-preview');
const html = fs.readFileSync(path.join(__dirname, 'simulator.html'));
const base = '127.0.0.1:' + port;

async function main() {
    const sim = await startSimulator(headUnit, stage, data);
    let tail = Promise.resolve();
    const send = (res, code, type, value) => {
        res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(value);
    };
    const json = (res, code, value) => send(res, code, 'application/json; charset=utf-8', JSON.stringify(value));
    http.createServer((req, res) => {
        if (req.headers.host !== base) return json(res, 403, {});
        const url = new URL(req.url, 'http://' + base);
        if (req.method === 'GET') {
            if (url.pathname === '/') return send(res, 200, 'text/html; charset=utf-8', html);
            if (url.pathname === '/frame.png') return send(res, 200, 'image/png', sim.image());
            if (url.pathname === '/state') return json(res, 200, sim.snapshot());
        }
        if (url.pathname !== '/input' || req.method !== 'POST') return json(res, 404, {});
        if (req.headers.origin !== 'http://' + base || req.headers['content-type'] !== 'application/json') {
            return json(res, 403, {});
        }
        let body = '';
        req.setEncoding('utf8');
        req.on('data', chunk => {
            body += chunk;
            if (body.length > 2000) req.destroy();
        });
        req.on('end', () => {
            let input;
            try { input = JSON.parse(body); } catch (error) { return json(res, 400, {}); }
            tail = tail.then(async () => {
                if (!await sim.input(input)) return json(res, 400, {});
                json(res, 200, sim.snapshot());
            }).catch(error => {
                console.error(error);
                json(res, 500, {});
            });
        });
    }).listen(port, '127.0.0.1', () => console.log('Navigation demo at http://' + base));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
