'use strict';

const WINDOW = 2500;
function speedGuard(now) {
    let at = null, revision = 0;
    const current = () => at !== null && now() >= at && now() - at <= WINDOW;
    return {
        current,
        revision: () => revision,
        receive(raw) {
            if (!current() || raw !== 0) revision++;
            at = raw === 0 ? now() : null;
        }
    };
}

function reader(guard, makeTransport, parse) {
    let pending = false, link;
    return async function read() {
        if (pending) return { status: 'busy' };
        if (!guard.current()) return { status: 'moving' };
        const epoch = guard.revision();
        const allowed = () => guard.current() && epoch === guard.revision();
        pending = true;
        try {
            if (!link) link = await makeTransport();
            if (!allowed()) return { status: 'moving' };
            if (!link || !link.available) return { status: 'unavailable' };
            const params = [0x02, 0x0C];
            const response = await link.physical(0x12, 0x19, params, 1800,
                data => (data[0] === 0x59 && data[1] === params[0]) || (data[0] === 0x7F && data[1] === 0x19),
                { hardTimeoutMs: 2000, callTimeoutMs: 1500, maxRetries: 0 });
            if (!allowed()) return { status: 'moving' };
            if (response && response[0] === 0x59 && (response.length < 3 || (response.length - 3) % 4 !== 0)) {
                return { status: 'unavailable' };
            }
            const result = parse(response, params);
            return result.ok ? { status: 'ok', codes: result.dtcs } : { status: 'unavailable' };
        } catch (e) {
            return { status: 'unavailable' };
        } finally { pending = false; }
    };
}

module.exports = { speedGuard, reader };
