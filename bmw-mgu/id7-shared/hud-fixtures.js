'use strict';
(function (factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else globalThis.BMWHudFixtures = factory();
})(function () {
    const routes={
    right:{street:"ул. Чистопольская",name:"Направо",arrow:"M29 52 V22 Q29 13 39 13 H60 M48 2 L60 13 L48 24",d:"M35 221 C35 171 35 132 35 105 Q35 80 66 64 L220 31",parts:["M35 218 L35 145","M35 145 L35 105 Q35 80 66 64","M66 64 L220 31"],traffic:["green","yellow","green"],lanes:["↑","↑","↱"],lane:2},
    left:{street:"ул. Кремлёвская",name:"Налево",arrow:"M54 52 V22 Q54 13 44 13 H12 M24 2 L12 13 L24 24",d:"M200 221 C200 171 200 129 200 105 Q200 80 168 64 L26 30",parts:["M200 218 L200 145","M200 145 L200 105 Q200 80 168 64","M168 64 L26 30"],traffic:["green","green","yellow"],lanes:["↰","↑","↑"],lane:0},
    round:{street:"площадь Лабораторная",name:"Второй съезд",arrow:"M40 53 V40 A16 16 0 1 1 54 28 L66 15 M54 15 H66 V27",d:"M102 223 V160 L102 130 A48 48 0 1 1 157 105 L215 45",parts:["M102 220 L102 130","M102 130 A48 48 0 1 1 157 105","M157 105 L215 45"],traffic:["green","yellow","green"],lanes:["↑","↱"],lane:1},
    fork:{street:"выезд на проспект",name:"Держитесь правее",arrow:"M25 51 V26 Q25 16 36 10 L58 4 M46 0 L58 4 L51 15",d:"M56 222 L72 147 Q79 110 120 86 L220 21",parts:["M56 219 L72 147","M72 147 Q79 110 120 86","M120 86 L220 21"],traffic:["green","red","yellow"],lanes:["↑","↑","↗"],lane:2},
    lanes:{street:"проспект Победы",name:"В правую полосу",arrow:"M23 51 V34 Q23 28 31 26 L58 14 M46 7 L58 14 L50 24",d:"M88 223 V160 Q88 131 128 112 L148 100 V25",parts:["M88 220 L88 160","M88 160 Q88 131 128 112 L148 100","M148 100 L148 25"],traffic:["green","green","green"],lanes:["↑","↑","↗"],lane:2},
    traffic:{street:"ул. Демо-маршрут",name:"Прямо",arrow:"M39 54 V4 M24 19 L39 4 L54 19",d:"M130 221 V25",parts:["M130 218 L130 151","M130 151 L130 91","M130 91 L130 25"],traffic:["red","yellow","green"],lanes:["↑","↑"],lane:1},
    missing:{street:"ул. Примерная",name:"Прямо",arrow:"M39 54 V4 M24 19 L39 4 L54 19",d:"M130 221 V25",parts:["M130 218 L130 151","M130 151 L130 91","M130 91 L130 25"],traffic:[null,null,null],lanes:null,lane:null}
    };
    const frames=[350,180,60,15,0];
    return { routes, frames };
});
