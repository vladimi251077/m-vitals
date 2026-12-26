'use strict';
// Baseline SOME/IP data; heater status is decoded separately.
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
module.exports={sources,store};
