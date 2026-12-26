'use strict';
const assert=require('node:assert/strict'),fs=require('fs'),path=require('path');
const model=require('../apps/bmw_mgu_heater_monitor/heater-model');
const {headUnit}=require('../../kit/tools/hu-stub.js');
const qa=path.resolve('heater-qa');fs.mkdirSync(qa,{recursive:true});
let now=100;const store=model.store(()=>now);
assert.equal(store.snapshot().coolant,null);
store.handlers.statusEngineTemperature({temperatureEngineDrive:83});
store.handlers.ExteriorTemperature({temperatureExterior:60});
store.handlers.statusBattery2({conditionBatteryChargingCondition:80});
assert.equal(store.snapshot().coolant,35);assert.equal(store.snapshot().outside,-10);assert.equal(store.snapshot().soc,80);
['voltage','heaterTemp','heaterState','pumpCommand','pumpFeedback','valveCommand','valveFeedback','flowCabin','flowEngine','inlet','outlet','inhibit'].forEach(k=>assert.equal(store.snapshot()[k],null));
assert.equal(model.flowAllowed(store.snapshot(),'Cabin'),false);
assert.equal(model.flowAllowed(model.stages[2],'Cabin'),true);
assert.equal(model.flowAllowed(model.stages[2],'Engine'),false);
assert.equal(model.flowAllowed(model.stages[4],'Cabin'),false);assert.equal(model.flowAllowed(model.stages[3],'Engine'),true);
store.handlers.statusEngineTemperature({temperatureEngineDrive:255});assert.equal(store.snapshot().coolant,null);
now+=22001;assert.equal(store.snapshot().soc,null);
console.log('PASS model: scaling, stale/invalid, no unconfirmed heater values, no invented flow, demo separate');
let frame,visibleHandler, watchers=[],closed=0,diagWatchers=[],requests=[],onResponse;
const fake={
 async watch(iface,instance,handlers,_log,opts){
  assert.ok(model.sources.some(s=>s[0]===iface&&s[1]===instance)||['de.bmw.infotainment.vehicle.Vehicle2','de.bmw.infrastructure.VehicleCondition','de.bmw.infotainment.lifecycle.lifecycle.Lifecycle','de.bmw.infrastructure.VehicleInformation','de.bmw.powertrain.Powertrain'].includes(iface));if(!opts){diagWatchers.push(handlers);return{available:true,shutdown(){}};} assert.ok([3000,9000].includes(opts.pollMs));
  watchers.push(handlers);return{available:true,shutdown(){closed++;}};
 },async proxy(iface,inst){assert.equal(iface,'com.harman.infotainment.systemfunctions.tasu.tasu.InternalTasu');return{};},async on(p,event,cb){assert.equal(event,'sendTasuResponse');onResponse=cb;},async onAvailable(p,cb){cb(true);},async call(p,method,params){assert.equal(method,'sendTasuRequest');assert.equal(params.targetAddress,0x78);assert.equal(params.serviceID,0x22);assert.deepEqual(Array.from(params.udsData),[0xd8,0xcc]);requests.push(params);const header=Buffer.alloc(9);header[6]=0x78;onResponse({errorCode:'NO_ERROR',udsResponse:Buffer.concat([header,Buffer.from('62d8cc710000804400000000000000','hex')])});return 'NO_ERROR';}
};
const quiet={info(){},warn(){},error:console.error,debug(){}};
const hu=headUnit(path.resolve('dist/bmw_mgu_heater_monitor'),{dataDir:qa,log:quiet,fresh:true,image(_n,img){frame=Buffer.isBuffer(img)?img:img.png();}});
const canvas=hu.ctx.canvas; hu.ctx.canvas=(w,h)=>{const cv=canvas(w,h);cv.own=true;return cv;};
hu.ctx.app={};hu.ctx.signals=fake;
hu.ctx.ui.isVisible=()=>true;
hu.ctx.ui.onVisible=fn=>{visibleHandler=fn;};
const flush=()=>new Promise(r=>setImmediate(r));
async function main(){
 hu.start();await flush();await hu.loopFn();
 assert.equal(watchers.length,8);
 fs.writeFileSync(path.join(qa,'live-no-data.png'),frame); await hu.handlers.BTN_1();await flush();assert.equal(watchers.length,8);assert.equal(requests.length,0); // no speed/state/power, cannot start
 watchers[0].statusEngineTemperature({temperatureEngineDrive:83});
 watchers[0].statusBattery2({conditionBatteryChargingCondition:82});
 watchers[1].ExteriorTemperature({temperatureExterior:60});
 await new Promise(r=>setTimeout(r,220));await hu.loopFn();
 fs.writeFileSync(path.join(qa,'live-confirmed-signals-mock.png'),frame);
 watchers[2].statusCarSpeed2({speedVehicleCentreOfGravity:0});watchers[3].VehicleCondition({statusConditionVehicle:10});watchers[4].powerStateDetailed({powerStateDetailed:'FULL_ON_USER_ON'});await hu.handlers.BTN_1();await flush();assert.equal(requests.length,0);watchers[6].DataPowerTrain2({statusGearSelectionDrive:'P'});watchers[5].statusHandBrake({statusContactHandBrake:'HANDBREMSE_ANGEZOGEN'});
 await hu.handlers.BTN_1();await new Promise(r=>setTimeout(r,220));await hu.loopFn();await flush();await flush();await new Promise(r=>setTimeout(r,220));await hu.loopFn();assert.equal(requests.length,1);fs.writeFileSync(path.join(qa,'synthetic-ihka-response-replay.png'),frame);
 watchers[2].statusCarSpeed2({speedVehicleCentreOfGravity:1});await new Promise(r=>setTimeout(r,220));await hu.loopFn();assert.equal(requests.length,1);
 await hu.handlers.BTN_2();await flush();
 const before=Buffer.from(frame);fs.writeFileSync(path.join(qa,'demo-burning.png'),frame);
 await new Promise(r=>setTimeout(r,220));await hu.loopFn();
 assert.ok(!frame.equals(before),'Demo flow should animate');
 fs.writeFileSync(path.join(qa,'demo-flow-next-frame.png'),frame);
 for(let k=0;k<12;k++){await new Promise(r=>setTimeout(r,220));await hu.loopFn();fs.writeFileSync(path.join(qa,'anim-'+String(k).padStart(2,'0')+'.png'),frame);}
 await hu.handlers.BTN_3();fs.writeFileSync(path.join(qa,'demo-hypothetical-engine.png'),frame);
 await hu.handlers.BTN_3();fs.writeFileSync(path.join(qa,'demo-cooldown.png'),frame);
 assert.equal(closed,8);
 await hu.handlers.BTN_1();await flush();
 assert.equal(watchers.length,16);
 await visibleHandler('MAIN',false);await flush();
 assert.equal(closed,16);
 console.log('PASS iDrive simulator: renders PNG, animation changes, demo toggle, live watchers close on hide or demo');
 process.exit(0);
}
main().catch(e=>{console.error(e);process.exit(1)});
