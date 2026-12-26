'use strict';
function fresh(v,now,ttl){return !!v&&Number.isFinite(v.at)&&v.at<=now&&now-v.at<=ttl;}
function parked(s,now){
  if(!s.visible||s.demo)return 'Экран не активен';
  if(!fresh(s.speed,now,6500)||s.speed.value===null)return 'Нет свежей скорости';
  if(s.speed.value!==0)return 'Автомобиль движется';
  if(!fresh(s.car,now,12000)||s.car.value===undefined)return 'Нет свежего состояния авто';
  if(!fresh(s.power,now,12000)||s.power.value!==true)return 'Нет подтверждения питания экрана';
  const state=s.car.value;
  if(state!==5&&state!==7&&state!==10)return 'Авто не в режиме диагностики / стоянки';
  const g=fresh(s.gear,now,12000)?s.gear.value:null,b=fresh(s.brake,now,6500)?s.brake.value:null;
  if(g&&g!=='P')return 'Селектор не P';
  if(state===10&&g!=='P'&&b!==true)return 'Нужны P или включённый стояночный тормоз';
  return null;
}
// Once explicitly started while parked, observation may continue in drive-ready state.
// Safety still fails closed on unknown speed, lifecycle or condition, and does not permit a moving start.
function drive(s,now){
  if(!s.visible||s.demo)return 'Экран не активен';
  if(!fresh(s.speed,now,6500)||!Number.isInteger(s.speed.value)||s.speed.value<0||s.speed.value>25600)return 'Нет свежей скорости';
  if(!fresh(s.car,now,12000)||s.car.value===undefined)return 'Нет свежего состояния авто';
  if(!fresh(s.power,now,12000)||s.power.value!==true)return 'Нет подтверждения питания экрана';
  if(s.car.value===10){if(s.speed.value>0&&fresh(s.gear,now,12000)&&s.gear.value==='P')return 'Противоречие скорости и P';return null;}
  return parked(s,now);
}
function format(s,now){
  const v=(x,t)=>fresh(x,now,t)&&x.value!==null&&x.value!==undefined?x.value:'—';
  const speed=v(s.speed,6500),g=v(s.gear,12000),b=v(s.brake,6500),car=v(s.car,12000),power=v(s.power,12000);
  return 'Скорость '+(speed==='—'?'—':(speed/64).toFixed(1))+' · АКПП '+g+' · Ручник '+(b===true?'вкл.':b===false?'выкл.':'—')+' · Авто '+car+' · Экран '+(power===true?'вкл.':power===false?'выкл.':'—');
}
module.exports={parked,drive,format};
