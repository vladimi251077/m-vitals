'use strict';
/**
 * dtc_info.js - локальные описания кодов неисправностей BMW (только чтение, без сети).
 *
 * Данные: dtc_db.pack (база описаний DTC из idrive7-apps, используется с разрешения авторов
 * апстрима) и diagnostic_i18n.pack (русские переводы + резервная таблица likely.json для
 * кодов, когда SGBD-вариант блока ещё не определён). Оба файла лежат рядом с приложением и
 * читаются через kit/runtime/pack.js.
 */
const path = require('path');
const pack = require('./kit/pack');

let DB = null, TR = null, SGBD = null;
function open() {
    if (!DB) { try { DB = pack.open(path.join(__dirname, 'dtc_db')); } catch (e) { DB = null; } }
    if (!TR) { try { TR = pack.open(path.join(__dirname, 'diagnostic_i18n')); } catch (e) { TR = null; } }
}
function hex(n, w) { return (Number(n) >>> 0).toString(16).toUpperCase().padStart(w || 2, '0'); }
function normCode(code) { return String(code || '').trim().toUpperCase().replace(/^0X/, '').padStart(6, '0'); }

/** SGBD-индекс блока (6 hex) -> имя варианта (DME8FF_R, KOMB_G11, ...). */
function variantOf(addr, sgbdId) {
    open();
    if (!DB) return '';
    if (!SGBD) SGBD = DB.json('sgbd_index.json') || {};
    const v = SGBD[hex(addr) + ' ' + String(sgbdId || '').toUpperCase()];
    return v && /^[A-Za-z0-9_]+$/.test(v) ? v : '';
}

const FAMILY_RU = {
    '23:D1C604': 'SAS: неожиданное соединение Ethernet между блоками (проверьте жгут и разъёмы Ethernet)',
    '61:03178A': 'ATM/TCB: ограничена работа в мобильной сети (проверьте антенну, SIM/eSIM и настройки связи)',
};

/** Английский текст из базы -> русский (если есть перевод), иначе оригинал. */
function translate(text) {
    open();
    const s = String(text == null ? '' : text).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/ +/g, ' ').trim();
    if (!s || !TR) return s;
    let v = null;
    try { v = TR.get('ru.json', s); } catch (e) { v = null; }
    if (!v) { try { v = TR.get('ru.json', s.replace(/[\x00-\x1f\x7f]/g, '')); } catch (e) { v = null; } }
    return v || s;
}

/** Найти описание кода: вариант блока -> адрес -> код (резерв). */
function describe(addr, codeInput, variant) {
    open();
    const code = normCode(codeInput);
    if (!DB) return { text: '', original: '', source: 'none', possible: false, translated: false };
    if (code === 'FFFFFF' || code === '000000') return { text: '', original: '', source: 'none', possible: false, translated: false };
    const a = hex(addr);
    const fam = FAMILY_RU[a + ':' + code];
    if (fam) return { text: fam, original: fam, source: 'family', possible: false, translated: true };
    const mk = (text, source, possible) => ({ text: translate(text), original: String(text), source: source, possible: !!possible, translated: translate(text) !== String(text) });
    try {
        const own = DB.get('dtc_texts.json', a + ':' + code);
        if (own && own !== 'Fault location not known') return mk(own, 'own', false);
        const v = variant && /^[A-Za-z0-9_]+$/.test(variant) ? variant : '';
        if (v) {
            const iv = DB.get('tables/variant/' + v.toLowerCase() + '.json', code) || DB.get('tables/addr/' + a + '.json', code);
            if (iv) return mk(iv, 'variant', false);
            const vt = DB.get('texts/' + v + '.json', code);
            if (vt) return mk(vt, 'variant', false);
        }
        if (!v) {
            const at = DB.get('tables/addr/' + a + '.json', code);
            if (at && at !== 'Fault location not known') return mk(at, 'addr', false);
        }
        const ct = DB.get('code_texts.json', code);
        if (ct && typeof ct === 'object' && ct[a]) return mk(ct[a], 'code_addr', false);
        if (v) {
            const codes = DB.get('tables/codes.json', code) || (typeof ct === 'string' ? ct : null);
            if (codes) return mk(codes, 'variant_code', false);
        }
        let lk = null;
        try { lk = TR ? TR.get('likely.json', code) : null; } catch (e) { lk = null; }
        if (lk && lk.t) return mk(lk.t, 'likely', !v || (lk.k || 1) > 1);
        if (!v) {
            const codes2 = DB.get('tables/codes.json', code) || (typeof ct === 'string' ? ct : null);
            if (codes2) return mk(codes2, 'codes', true);
        }
        const n = DB.get('tables/ambiguous.json', code);
        if (n > 0) return { text: 'Возможных описаний: ' + n + ' (зависит от типа блока)', original: n + ' possible texts (depends on unit type)', source: 'ambiguous', possible: true, translated: true };
    } catch (e) { /* повреждённая база — покажем общее пояснение */ }
    return { text: '', original: '', source: 'none', possible: false, translated: false };
}

/* ---------- пояснение: что это и на что влияет ---------- */
const RULES = [
    { re: /absent|no message|not received|missing|no signal|message .* lost|timeout|telegram .*absent/, what: 'Блок не получил по шине (CAN/LIN/Ethernet) управляющее сообщение от другого блока. Это потеря данных, а не обязательно поломка самого блока: причиной может быть сбой питания, обрыв или окисление провода, неисправность блока-источника либо сбой связи.', check: 'Проверьте блок-источник, разъёмы и целостность шины; сначала устраните ошибки в блоке-источнике и проверьте питание.' },
    { re: /invalid signal|not valid|implausible|plausibility|out of range|signal .* invalid/, what: 'Блок получил недостоверный или противоречивый сигнал от источника и не может использовать эти данные. Возможны сбой датчика или блока-источника, помеха, плохой контакт или неверная кодировка.', check: 'Проверьте датчик и блок-источник, разъёмы и проводку; сравните показания с соседними датчиками.' },
    { re: /\begr\b|egr cooler|egr valve|exhaust gas recirculation/, what: 'Клапан и охладитель EGR возвращают часть выхлопных газов во впуск, снижая температуру сгорания и выбросы NOx. При снижении эффективности охладителя или заклинивании байпасной заслонки двигатель может неровно работать на малых нагрузках, расти расход топлива и дымность, а система экологии фиксирует превышение выбросов.', check: 'Проверьте клапан EGR, байпасную заслонку, охладитель EGR и подводящие трубки; при необходимости очистите или замените узлы.' },
    { re: /microphone/, what: 'Микрофон используется для громкой связи и голосовых команд. Он не откалиброван: собеседник может плохо слышать, голосовые команды и телефонная книга могут работать некорректно.', check: 'Проверьте микрофон, его подключение и выполните калибровку микрофона в условиях сервиса.' },
    { re: /ethernet/, what: 'Сбой Ethernet-соединения между блоками. Может нарушаться обмен данными камер и ассистентов, появляться ошибки связи в нескольких блоках одновременно.', check: 'Проверьте Ethernet-жгут, разъёмы и питание участвующих блоков; найдите первичную ошибку связи.' },
    { re: /mobile (phone )?network|tcb|telematics|emergency call|sim|mobile network/, what: 'Блок телематики (ATM/TCB) отвечает за мобильную связь, экстренный вызов, онлайн-сервисы и удалённые функции. При ограничении сети часть этих сервисов может не работать.', check: 'Проверьте антенну, SIM/eSIM, настройки мобильной сети и ошибки блока телематики.' },
    { re: /particulate|dpf|opf|soot|ash|regen/, what: 'Сажевый фильтр задерживает частицы сажи в выхлопе. При ошибке возможны ограничение мощности, сбои регенерации, рост расхода и дымность.', check: 'Проверьте датчики давления/температуры фильтра и условия регенерации; при необходимости выполните обслуживание DPF/OPF.' },
    { re: /nox|scr|adblue|reductant|denox/, what: 'Система нейтрализации NOx отвечает за очистку выхлопа. Ошибка может снизить экологические показатели и привести к ограничению мощности.', check: 'Проверьте датчик NOx, систему AdBlue/SCR, дозирующий модуль и качество жидкости.' },
    { re: /injector|injection|rail pressure|high pressure fuel/, what: 'Система впрыска топлива влияет на запуск, тягу и ровность работы двигателя. При ошибке возможны троение, вибрация, потеря мощности и повышение расхода.', check: 'Проверьте форсунки, давление топлива, проводку и герметичность топливной системы.' },
    { re: /glow plug|glow control|preheat/, what: 'Свечи накаливания помогают запуску дизеля и снижают дымность при прогреве. Неисправность может затруднить холодный запуск.', check: 'Проверьте свечи накаливания, блок управления накалом и проводку.' },
    { re: /turbo|boost|charge pressure|wastegate|charge air/, what: 'Система наддува отвечает за давление во впуске и тягу двигателя. При ошибке возможна потеря мощности, ограничение наддува и рывки.', check: 'Проверьте турбину, актуатор/вестгейт, патрубки интеркулера и датчики давления.' },
    { re: /battery|voltage|alternator|generator|power supply|terminal/, what: 'Система электропитания обеспечивает запуск и работу электроники. Слабый заряд или скачки напряжения могут вызывать множество вторичных ошибок в разных блоках.', check: 'Проверьте АКБ, клеммы, генератор и напряжение бортовой сети под нагрузкой.' },
    { re: /abs|dsc|brake|esp|asc|wheel speed/, what: 'Система тормозов и стабилизации управляет ABS, DSC/ASC и распределением момента. Ошибка может отключить часть электронных ассистентов и ухудшить управляемость на скользком покрытии.', check: 'Проверьте датчики ABS, блок DSC, тормозные датчики и проводку; не откладывайте диагностику тормозной системы.' },
    { re: /steering|eps|steer/, what: 'Электроусилитель руля и датчики угла поворота влияют на усилие на руле и работу ассистентов. Ошибка может изменить поведение рулевого управления.', check: 'Проверьте блок EPS, датчик угла руля, питание и разъёмы.' },
    { re: /airbag|acsm|restraint|seat belt/, what: 'Система пассивной безопасности управляет подушками и натяжителями ремней. При ошибке часть системы может быть отключена — это критично для безопасности.', check: 'Не откладывайте проверку: обратитесь в сервис для диагностики ACSM, разъёмов и пиропатронов.' },
    { re: /camera|kafas|radar|sas|lidar|assist|park|pdc/, what: 'Камера, радар или блок ассистентов обеспечивают работу систем помощи водителю. При ошибке часть ассистентов может работать некорректно или отключиться.', check: 'Проверьте чистоту датчиков, их питание, калибровку и ошибки в блоке-источнике.' },
    { re: /gearbox|transmission|egs|clutch|shift/, what: 'Коробка передач и её электроника отвечают за переключение и передачу момента. Ошибка может вызвать рывки, задержки или переход в аварийный режим.', check: 'Проверьте уровень и состояние масла АКПП, блок EGS, мехатроник и разъёмы.' },
    { re: /oil pressure|oil level|oil condition|oil sensor/, what: 'Система смазки двигателя критична для ресурса. Ошибка может указывать на низкое давление/уровень масла или неисправность датчика.', check: 'Проверьте уровень и давление масла; при низком давлении не продолжайте движение.' },
    { re: /coolant|thermostat|overheat|temperature/, what: 'Система охлаждения поддерживает рабочую температуру двигателя. Ошибка может привести к перегреву или неверному прогреву.', check: 'Проверьте уровень антифриза, термостат, помпу, датчики температуры и герметичность системы.' },
    { re: /fuel pump|low pressure fuel|lpfp|fuel level|tank/, what: 'Топливная система обеспечивает подачу топлива к двигателю. Ошибка может вызвать провалы тяги, затруднённый запуск или неверный уровень топлива.', check: 'Проверьте топливный насос, фильтр, реле и проводку.' },
    { re: /sensor|switch|actuator|motor|valve/, what: 'Блок зафиксировал неисправность датчика, исполнительного механизма или цепи управления. Это может влиять на работу конкретной функции автомобиля.', check: 'Проверьте соответствующий датчик/привод, разъём и целостность проводки.' },
];

function explain(o) {
    const en = String((o && (o.original || o.text)) || '').toLowerCase();
    const unit = (o && o.unit) || 'блок';
    let hit = null;
    for (let i = 0; i < RULES.length; i++) { if (RULES[i].re.test(en)) { hit = RULES[i]; break; } }
    if (hit) return { what: hit.what, check: hit.check };
    if (en) {
        return {
            what: 'Блок «' + unit + '» зафиксировал событие: ' + (o.text || o.original) + '. Это описание относится к конкретной функции блока; само по себе оно не всегда означает неисправность самого блока — часто причина в датчике, проводке, питании или связанном блоке.',
            check: 'Проверьте связанные жгуты, разъёмы и питание; при необходимости выполните углублённую диагностику в BMW ISTA.',
        };
    }
    return {
        what: 'Для этого кода в локальной базе нет текстового описания (или блок не сообщил свой SGBD-идентификатор). Известны блок, код и биты статуса ISO 14229 — их можно использовать для поиска в BMW ISTA.',
        check: 'Проверьте блок-источник и связанные системы; при активной ошибке не откладывайте диагностику.',
    };
}

module.exports = { variantOf, describe, explain, translate, normalizeCode: normCode };
