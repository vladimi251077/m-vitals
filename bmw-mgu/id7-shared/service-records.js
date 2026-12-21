'use strict';
(function (factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else globalThis.BMWServiceRecords = factory();
})(function () {
    const components=['Моторное масло','АКПП','Раздаточная коробка','Передний дифференциал','Задний дифференциал'];
    const cats=['Двигатель','Тормоза','Жидкости','Шины','Трансмиссия','Другое',...components];
    const today=()=>{const t=new Date();return [t.getFullYear(),String(t.getMonth()+1).padStart(2,'0'),String(t.getDate()).padStart(2,'0')].join('-')};
    const str=(s,max)=>typeof s==='string'&&s.length<=max;
    function validDate(s){if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s))return false;let d=new Date(s+'T00:00:00Z');return !isNaN(d)&&d.toISOString().slice(0,10)===s}
    const optionalDate=x=>x===null||validDate(x), validNum=(n,max,int=false)=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=max&&(!int||Number.isInteger(n)), optionalNum=(n,max,int=false)=>n===null||validNum(n,max,int);
    function dateAfterMonths(date,months){
      const [year,month,day]=date.split('-').map(Number);
      const target=new Date(date+'T00:00:00Z');
      target.setUTCFullYear(year,month-1+months+1,0);
      target.setUTCDate(Math.min(day,target.getUTCDate()));
      return target.toISOString().slice(0,10);
    }
    function validateEntry(e,old=false){if(!e||!str(e.id,80)||!e.id||!str(e.title,120)||!e.title.trim()||!cats.includes(e.category)||!validDate(e.date)||e.date>today()||!optionalNum(e.odo,2000000,true)||!optionalNum(e.cost,10000000)||!str(e.parts,300)||!str(e.shop,120)||!str(e.notes,500)||!optionalDate(e.nextDate)||!optionalNum(e.nextKm,2000000,true)||e.nextDate!==null&&e.nextDate<e.date||e.nextKm!==null&&e.odo!==null&&e.nextKm<e.odo)throw Error('Некорректная запись журнала');
    const o={id:e.id,title:e.title.trim(),category:e.category,date:e.date,odo:e.odo,cost:e.cost,parts:e.parts,shop:e.shop,notes:e.notes,nextDate:e.nextDate,nextKm:e.nextKm};
    if(e.intervalMonths!=null){
      if(!validNum(e.intervalMonths,120,true)||!e.intervalMonths||e.nextDate!==dateAfterMonths(e.date,e.intervalMonths))throw Error('Некорректный интервал по дате');
      o.intervalMonths=e.intervalMonths;
    }
    if(e.intervalKm!=null){
      if(!validNum(e.intervalKm,2000000,true)||!e.intervalKm||e.odo===null||e.nextKm!==e.odo+e.intervalKm)throw Error('Некорректный интервал по пробегу');
      o.intervalKm=e.intervalKm;
    }
    if(!old){if(!Array.isArray(e.revisions)||e.revisions.length>100)throw Error('Некорректная история изменений');o.revisions=e.revisions.map(r=>{if(!r||!str(r.at,40)||!Number.isFinite(Date.parse(r.at)))throw Error('Некорректное время изменения');return {at:r.at,entry:validateEntry(r.entry,true)}})}return o}
    function validateState(s){if(!s||s.version!==1||!Array.isArray(s.entries)||s.entries.length>2000)throw Error('Неверный формат или версия файла');if(!optionalNum(s.km,2000000,true)||!optionalDate(s.kmDate)||s.kmDate!==null&&s.kmDate>today()||(s.km===null)!==(s.kmDate===null))throw Error('Неверные данные пробега');let entries=s.entries.map(e=>validateEntry(e));if(new Set(entries.map(e=>e.id)).size!==entries.length)throw Error('Повторяющиеся идентификаторы');return {version:1,entries,km:s.km,kmDate:s.kmDate,theme:s.theme==='light'?'light':'dark'}}
    function empty(){return {version:1,entries:[],km:null,kmDate:null,theme:'dark'}}
    return { components, cats, today, validDate, validNum, dateAfterMonths, validateEntry, validateState, empty };
});
