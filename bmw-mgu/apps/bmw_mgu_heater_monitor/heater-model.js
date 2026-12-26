'use strict';
// The exact heater/valve/pump feedback mapping is not known for this vehicle.
// Decoder below is based on the existing Winter Health app. No UDS or write calls.
const sources = [
  ['de.bmw.infotainment.vehicle.CDS','1', ['statusEngineTemperature','statusBattery2']],
  ['de.bmw.infrastructure.EnvironmentalInformation','1',['ExteriorTemperature']]
];
const FIELDS = ['coolant','outside','soc','voltage','heaterTemp','heaterState','pumpCommand','pumpFeedback','valveCommand','valveFeedback','flowCabin','flowEngine','inlet','outlet','inhibit'];
function linear(raw,k,o,min,max) {
  if(!Number.isInteger(raw)||raw<0||raw===255)return null;
  const n=raw*k+o;return n>=min&&n<=max?n:null;
}
function store(now) {
  let records={};
  const put=(key,val)=>{records[key]={value:val,at:now()};};
  const handlers={
    statusEngineTemperature(v){put('coolant',linear(v&&v.temperatureEngineDrive,1,-48,-48,180));},
    statusBattery2(v){const x=v&&v.conditionBatteryChargingCondition;put('soc',Number.isInteger(x)&&x>=0&&x<=100?x:null);},
    ExteriorTemperature(v){put('outside',linear(v&&v.temperatureExterior,0.5,-40,-40,70));}
  };
  return {
    handlers,clear(){records={};},
    clearGroup(keys){keys.forEach(k=>{delete records[k];});},
    snapshot(){
      const out={},t=now();
      FIELDS.forEach(k=>{const r=records[k];out[k]=r&&r.at<=t&&t-r.at<=22000?r.value:null;});
      return out;
    }
  };
}
const stages=[
  {label:'ОЖИДАНИЕ',heaterState:'Выключен',heaterTemp:20,coolant:34,outside:-10,soc:80,voltage:12.4,pumpCommand:'Выкл.',pumpFeedback:'Нет вращения',valveCommand:'Салон',valveFeedback:'Салон',flowCabin:false,flowEngine:false,inlet:20,outlet:20,inhibit:'Нет запроса'},
  {label:'РОЗЖИГ',heaterState:'Розжиг',heaterTemp:35,coolant:34,outside:-10,soc:79,voltage:12.1,pumpCommand:'Вкл.',pumpFeedback:'Работает',valveCommand:'Салон',valveFeedback:'Салон',flowCabin:true,flowEngine:false,inlet:25,outlet:35,inhibit:'—'},
  {label:'ОТОПЛЕНИЕ',heaterState:'Горение',heaterTemp:84,coolant:35,outside:-10,soc:78,voltage:12.2,pumpCommand:'Вкл.',pumpFeedback:'Работает',valveCommand:'Салон',valveFeedback:'Салон',flowCabin:true,flowEngine:false,inlet:55,outlet:84,inhibit:'—'},
  {label:'УСЛОВНЫЙ КОНТУР ДВИГАТЕЛЯ (НЕ ПОДТВЕРЖДЁН)',heaterState:'Горение',heaterTemp:76,coolant:48,outside:-10,soc:77,voltage:12.2,pumpCommand:'Вкл.',pumpFeedback:'Работает',valveCommand:'Двигатель',valveFeedback:'Двигатель',flowCabin:false,flowEngine:true,inlet:46,outlet:76,inhibit:'Стендовая модель'},
  {label:'ПРОДУВКА',heaterState:'Остывание',heaterTemp:58,coolant:35,outside:-10,soc:78,voltage:12.3,pumpCommand:'Вкл.',pumpFeedback:'Работает',valveCommand:'Салон',valveFeedback:'Неизвестно',flowCabin:null,flowEngine:null,inlet:48,outlet:58,inhibit:'Завершение цикла'}
];
function flowAllowed(s,branch){return s['flow'+branch]===true&&s.pumpFeedback==='Работает';}
module.exports={sources,store,stages,flowAllowed};
