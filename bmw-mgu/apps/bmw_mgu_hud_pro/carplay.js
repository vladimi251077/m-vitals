'use strict';

const { decodeEvents } = require('./decode-guidance');

const MANAGER = 'de.bmw.infotainment.a4a.carplay.CarPlayManager';
const GUIDANCE = 'de.bmw.infotainment.navigation.guiding.Guidance';
const EVENTS = 'de.bmw.infotainment.navigation.guiding.GuidanceEventList';
const STATUS = {
    unavailable: 'Интерфейс CarPlay недоступен',
    inactive: 'Запусти маршрут в CarPlay',
    pending: 'Жду следующий манёвр от CarPlay',
    ready: 'Манёвр и расстояние · источник CarPlay'
};

function monotonic() {
    const time = process.hrtime();
    return time[0] * 1000 + time[1] / 1e6;
}

function request() {
    return { viewConfigs: [{
        viewport: {
            startPoint: { anchorPoint: { standardReferencePoint: 'CCP' }, offsets: [] },
            maxElementCount: 6, endPoints: [], includedTypes: ['INCLUDE_ACTIVE_MANEUVERS', 'INCLUDE_ALONG_MAIN_ROAD', 'INCLUDE_DESTINATIONS']
        },
        options: [], minimumUpdateIntervalMs: 1000, segmentItemRasterLength: 100
    }] };
}

function client(signals, now) {
    let session = null, pending = false;
    const stop = sub => {
        if (sub && sub.shutdown) Promise.resolve().then(() => sub.shutdown()).catch(() => {});
    };

    function open() {
        if (session) return;
        const s = session = { active: null, provider: null, epoch: 0, cue: null, next: 0, proxy: null, subs: {}, state: {} };
        function field(key, value) {
            if (session !== s || s[key] === value) return;
            s[key] = value;
            s.cue = null;
            s.epoch++;
        }
        function watch(key, iface, instance, name) {
            signals.watch(iface, instance, { [name]: value => field(key, value) })
                .then(sub => {
                    if (session !== s) stop(sub);
                    else s.subs[key] = sub;
                }).catch(() => {});
        }
        watch('active', MANAGER, 'CarPlayManagerInst1', 'projectedGuidanceActive');
        watch('provider', GUIDANCE, 'Main_Instance', 'guidingProvider');
    }

    function close() {
        const old = session;
        session = null;
        if (old) {
            Object.keys(old.subs).forEach(key => stop(old.subs[key]));
            if (old.proxy) stop(old.proxy);
        }
    }

    function status(s) {
        const available = ['active', 'provider'].map(key => {
            const sub = s.subs[key], available = !!(sub && sub.available && !sub.error);
            if (!available && s.state[key]) {
                s[key] = null;
                s.cue = null;
                s.epoch++;
            }
            s.state[key] = available;
            return available;
        });
        if (!available.every(Boolean)) return 'unavailable';
        return s.active === true && (s.provider === 'CAR_PLAY' || s.provider === 1) ? 'pending' : 'inactive';
    }

    async function poll() {
        const s = session;
        if (!s || pending || now() < s.next || status(s) !== 'pending') return;
        s.next = now() + 1000;
        pending = true;
        const epoch = s.epoch;
        try {
            if (!s.proxy) {
                const proxy = await signals.proxy(EVENTS, 'Main_Instance');
                if (session !== s) { stop(proxy); return; }
                s.proxy = proxy;
            }
            if (session !== s || status(s) !== 'pending' || s.epoch !== epoch) return;
            const reply = await signals.call(s.proxy, 'queryContent', request(), 900);
            if (session !== s || status(s) !== 'pending' || s.epoch !== epoch) return;
            const result = decodeEvents(reply);
            const turn = result.ok && result.events[0];
            if (turn && !turn.unreliable) {
                const { kind, dir, exit, flag, dist, unit } = turn;
                s.cue = { turn: { kind, dir, exit, flag, dist, unit }, at: now() };
            } else s.cue = null;
        } catch (e) {
            s.cue = null;
            s.next = now() + (s.proxy ? 3000 : 10000);
            stop(s.proxy);
            s.proxy = null;
        } finally {
            pending = false;
        }
    }

    function view() {
        const s = session;
        if (!s) return { status: STATUS.inactive };
        const mode = status(s);
        if (mode === 'pending' && s.cue && now() - s.cue.at <= 3000) {
            return { status: STATUS.ready, turn: s.cue.turn };
        }
        return { status: STATUS[mode] };
    }

    return { open, close, poll, view };
}

module.exports = { client, monotonic };
