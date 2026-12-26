'use strict';
// IHKA_G05 SHZH_STATUS; documented status fields, not independent flow sensors.
const STATES={0:'Выключен / ожидание',1:'Выключен / продувка',2:'Аварийная продувка',3:'Аварийная продувка',4:'Запуск',5:'Пауза регуляции',6:'Нагрев активен',8:'Блокировка',9:'Продувка / пауза'};
const inRange=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max?x:null;
function decode(uds){
  if(!uds||uds.length!==15||uds[0]!==0x62||uds[1]!==0xd8||uds[2]!==0xcc||!Array.from(uds).every(n=>Number.isInteger(n)&&n>=0&&n<=255))return null;
  const d=Array.from(uds).slice(3), pump=inRange(d[9],0,10), valve=inRange(d[10],0,100), power=inRange(d[11],0,10);
  return {operationCode:STATES[d[8]]?d[8]:null,pumpRaw:d[9],valveRaw:d[10],powerRaw:d[11],blowerRaw:d[7],meterRaw:d[6],plugRaw:d[5],heaterCode:d[0]===255?null:d[0],heaterState:STATES[d[8]]||null,voltage:d[3]===255?null:d[3]/10,heaterTemp:d[4]>=254?null:d[4]-40,pumpPct:pump===null?null:pump*10,valvePct:valve,powerPct:power===null?null:power*10,blowerRpm:d[7]>=254?null:d[7]*100,meterHz:d[6]>=254?null:d[6]*0.05,plugPwm:d[5]>200?null:d[5]*0.5,inhibit:d[8]===8?'Блокировка (код причины недоступен)':null};
}
function display(snapshot){
  if(!snapshot)return {};
  const s=Object.assign({},snapshot);
  s.pumpFeedback=s.pumpPct===null?null:s.pumpPct+' % по IHKA';
  s.valveFeedback=s.valvePct===null?null:s.valvePct===100?'Малый · 100 %':s.valvePct===0?'Большой · 0 %':s.valvePct+' % по IHKA';
  // No assertion of actual flow, physical actuator feedback, or engine heating.
  return s;
}
const indicator=(tone,label)=>({tone,label});
function percentStatus(value,raw,error,missing){
  if(raw===error)return indicator('fault','ОШИБКА');
  if(missing!==undefined&&raw===missing)return indicator('off','НЕ УСТ.');
  if(value==null)return indicator('unknown','НЕТ ДАННЫХ');
  return value>0?indicator('on','АКТИВЕН'):indicator('off','ВЫКЛ');
}
function lamps(s){
  const op=s.operationCode;
  let heater=indicator('unknown','НЕТ ДАННЫХ');
  if(op===2||op===3||op===8||s.powerRaw===14)heater=indicator('fault',op===8?'БЛОКИРОВКА':'ОШИБКА');
  else if(op===0)heater=indicator('off','ВЫКЛ');
  else if(op===6)heater=indicator(s.powerPct>0?'on':'transition',s.powerPct>0?'НАГРЕВ':'АКТИВЕН / 0%');
  else if(op===4)heater=indicator('transition','РОЗЖИГ');
  else if(op===1||op===9)heater=indicator('transition','ПРОДУВКА');
  else if(op===5)heater=indicator('transition','ПАУЗА');
  let valve=indicator('unknown','НЕТ ДАННЫХ');
  if(s.valveRaw===254)valve=indicator('fault','ОШИБКА');
  else if(s.valveRaw===253)valve=indicator('off','НЕ УСТ.');
  else if(s.valvePct===100)valve=indicator('on','МАЛЫЙ 100%');
  else if(s.valvePct===0)valve=indicator('on','БОЛЬШОЙ 0%');
  else if(s.valvePct!=null)valve=indicator('transition','ПОЛОЖ. '+s.valvePct+'%');
  return {heater,valve,pump:percentStatus(s.pumpPct,s.pumpRaw,14,13),fan:percentStatus(s.blowerRpm,s.blowerRaw,254),fuel:percentStatus(s.meterHz,s.meterRaw,254),glow:percentStatus(s.plugPwm,s.plugRaw,254)};
}
module.exports={decode,display,lamps};
