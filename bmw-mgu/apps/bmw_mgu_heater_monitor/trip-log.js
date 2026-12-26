'use strict';
const fs=require('fs');const path=require('path');const crypto=require('crypto');
// Holds the latest bounded session locally; no location, VIN, or external upload.
function tripLog(dataDir,now){
  const file=typeof dataDir==='string'&&dataDir?path.join(dataDir,'heater-last-session.json'):null;
  let run=null,error=false;
  if(file)try{const st=fs.statSync(file);if(st.size<=65536){const old=JSON.parse(fs.readFileSync(file,'utf8'));if(old&&Array.isArray(old.samples)&&old.samples.length<=200){run=old;if(run.end===null){run.end=run.samples.length?run.samples[run.samples.length-1].at:run.start;run.reason='Предыдущий сеанс завершился';}};}}catch(e){if(e.code!=='ENOENT')error=true;}
  function save(){if(!file){error=true;return;}let tmp=null;try{if(!fs.statSync(dataDir).isDirectory())throw Error('Missing app data directory');tmp=file+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';fs.writeFileSync(tmp,JSON.stringify(run),{flag:'wx',mode:0o600});fs.renameSync(tmp,file);tmp=null;error=false;}catch(e){error=true;}finally{if(tmp)try{fs.unlinkSync(tmp);}catch(e){}}}
  function begin(){run={start:now(),end:null,reason:null,samples:[]};save();}
  function record(s,speed){if(!run||run.end!==null)return;const x={at:now(),moving:typeof speed==='number'&&speed>0,speed:typeof speed==='number'?speed/64:null,operation:s.operationCode,heaterCode:s.heaterCode,heaterTemp:s.heaterTemp,voltage:s.voltage,pump:s.pumpPct,valve:s.valvePct,power:s.powerPct};run.samples.push(x);if(run.samples.length>200)run.samples.shift();save();}
  function end(reason){if(!run||run.end!==null)return;run.end=now();run.reason=String(reason||'Остановлено').slice(0,120);save();}
  function summary(){const a=run?run.samples:[],moving=a.filter(x=>x.moving),known=moving.filter(x=>typeof x.power==='number'),heat=known.filter(x=>x.power>0);const temps=moving.map(x=>x.heaterTemp).filter(Number.isFinite);const powers=known.map(x=>x.power);return {count:a.length,moving:moving.length,known:known.length,heating:heat.length,maxTemp:temps.length?Math.max.apply(null,temps):null,maxPower:powers.length?Math.max.apply(null,powers):null,active:!!run&&run.end===null,stored:!error&&!!file};}
  return {begin,record,end,summary};
}
module.exports={tripLog};
