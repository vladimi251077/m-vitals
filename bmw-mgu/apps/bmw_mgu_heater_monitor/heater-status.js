'use strict';
// IHKA_G05 SHZH_STATUS; documented status fields, not independent flow sensors.
const STATES={0:'Выключен / ожидание',1:'Выключен / продувка',2:'Аварийная продувка',3:'Аварийная продувка',4:'Запуск',5:'Пауза регуляции',6:'Нагрев активен',8:'Блокировка',9:'Продувка / пауза'};
const inRange=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max?x:null;
function decode(uds){
  if(!uds||uds.length!==15||uds[0]!==0x62||uds[1]!==0xd8||uds[2]!==0xcc||!Array.from(uds).every(n=>Number.isInteger(n)&&n>=0&&n<=255))return null;
  const d=Array.from(uds).slice(3), pump=inRange(d[9],0,10), valve=inRange(d[10],0,100), power=inRange(d[11],0,10);
  return {heaterCode:d[0]===255?null:d[0],heaterState:STATES[d[8]]||null,voltage:d[3]===255?null:d[3]/10,heaterTemp:d[4]>=254?null:d[4]-40,pumpPct:pump===null?null:pump*10,valvePct:valve,powerPct:power===null?null:power*10,blowerRpm:d[7]>=254?null:d[7]*100,meterHz:d[6]>=254?null:d[6]*0.05,plugPwm:d[5]>200?null:d[5]*0.5,inhibit:d[8]===8?'Блокировка (код причины недоступен)':null};
}
function display(snapshot){
  if(!snapshot)return {};
  const s=Object.assign({},snapshot);
  s.pumpFeedback=s.pumpPct===null?null:s.pumpPct+' % по IHKA';
  s.valveFeedback=s.valvePct===null?null:s.valvePct===100?'Малый · 100 %':s.valvePct===0?'Большой · 0 %':s.valvePct+' % по IHKA';
  // No assertion of actual flow, physical actuator feedback, or engine heating.
  return s;
}
module.exports={decode,display};
