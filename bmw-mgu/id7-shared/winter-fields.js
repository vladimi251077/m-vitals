'use strict';
(function (factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else globalThis.BMWWinterFields = factory();
})(function () {
    const fields=[['outside','Снаружи','°C',-100,100],['coolant','Охлаждающая жидкость','°C',-100,250],['oil','Температура масла','°C',-100,250],['battery','Напряжение сети 12 В','В',0,40],['fl','Переднее левое','бар',0,10],['fr','Переднее правое','бар',0,10],['rl','Заднее левое','бар',0,10],['rr','Заднее правое','бар',0,10]];
    return { fields };
});
