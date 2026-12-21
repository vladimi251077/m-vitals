'use strict';

const { decodeEvents } = require('./decode-guidance');

const MANAGER = 'de.bmw.infotainment.a4a.carplay.CarPlayManager';
const GUIDANCE = 'de.bmw.infotainment.navigation.guiding.Guidance';
const EVENTS = 'de.bmw.infotainment.navigation.guiding.GuidanceEventList';
const STATUS = {
    unavailable: 'Интерфейс CarPlay недоступен',
    inactive: 'Запусти маршрут в CarPlay',
    pending: 'Жду следующий манёвр от CarPlay',
    ready: 'Манёвр и расстояние · источник CarPlay',
    connecting: 'Подключаюсь к интерфейсам CarPlay',
    manager_unavailable: 'Нет интерфейса CarPlayManager',
    provider_unavailable: 'Нет интерфейса Guidance',
    waiting_active: 'Нет статуса активного маршрута',
    waiting_provider: 'Нет данных об источнике маршрута',
    other_provider: 'Активен другой источник навигации',
    read_error: 'Ошибка чтения манёвра · повторите подключение',
    empty: 'Маршрут есть, но манёвр не передан',
    invalid: 'Получен непригодный манёвр',
    stale: 'Данные манёвра устарели'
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
    let session = null;
    const stop = sub => {
        if (sub && sub.shutdown) Promise.resolve().then(() => sub.shutdown()).catch(() => {});
    };

    function open() {
        if (session) return;
        const s = session = { active: null, provider: null, epoch: 0, cue: null, next: 0, proxy: null, subs: {}, state: {}, settled: {}, pending: false, outcome: null };
        function field(key, value) {
            if (session !== s || s[key] === value) return;
            s[key] = value;
            s.cue = null;
            s.outcome = null;
            s.epoch++;
        }
        function watch(key, iface, instance, name) {
            Promise.resolve().then(() => signals.watch(iface, instance, { [name]: value => field(key, value) }))
                .then(sub => {
                    if (session !== s) stop(sub);
                    else { s.subs[key] = sub; s.settled[key] = true; }
                }).catch(() => { if (session === s) s.settled[key] = true; });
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
        if (!s.settled.active || !s.settled.provider) return 'connecting';
        if (!available[0]) return 'manager_unavailable';
        if (!available[1]) return 'provider_unavailable';
        if (s.active !== true && s.active !== false) return 'waiting_active';
        if (!s.active) return 'inactive';
        if (s.provider === null || s.provider === undefined) return 'waiting_provider';
        return (s.provider === 'CAR_PLAY' || s.provider === 1) ? 'pending' : 'other_provider';
    }

    async function poll() {
        const s = session;
        if (!s || s.pending || now() < s.next || status(s) !== 'pending') return;
        s.next = now() + 1000;
        s.pending = true;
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
            if (turn && !turn.unreliable && turn.dist && turn.unit) {
                const { kind, dir, exit, flag, dist, unit, road } = turn;
                s.cue = { turn: { kind, dir, exit, flag, dist, unit, road }, at: now() };
                s.outcome = null;
            } else { s.cue = null; s.outcome = !result.ok || turn ? 'invalid' : 'empty'; }
        } catch (e) {
            s.cue = null;
            s.outcome = 'read_error';
            s.next = now() + (s.proxy ? 3000 : 10000);
            stop(s.proxy);
            s.proxy = null;
        } finally {
            s.pending = false;
        }
    }

    function view() {
        const s = session;
        if (!s) return { code: 'inactive', status: STATUS.inactive };
        const mode = status(s);
        if (mode === 'pending' && s.cue && now() - s.cue.at <= 3000) {
            return { code: 'ready', status: STATUS.ready, turn: s.cue.turn };
        }
        const code = mode === 'pending' ? s.cue ? 'stale' : s.outcome || 'pending' : mode;
        return { code, status: STATUS[code] };
    }

    return { open, close, poll, view };
}

module.exports = { client, monotonic };
