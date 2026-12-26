'use strict';
const mgu=require('./kit/mgu');
const ui=require('./surface');
const model=require('./heater-model');
const {ReadOnlyDiag}=require('./kit/readonly-diag');
const {fromValue,powerOn}=require('./kit/condition');
const {session}=require('./read-session');
const {display,lamps}=require('./heater-status');
const {parked,drive,format}=require('./parking-guard');
const {tripLog}=require('./trip-log');
const Car=require('./kit/car');
const {colors,card,text}=ui;
const warm='#ffaf69', cool='#63bde4', ink='#e7f2ff', muted='#8297a9', grey='#3d5164';
function create(ctx,redraw) {
  let phase=0,prior='',lastRender=0,visible=ctx.ui.isVisible('MAIN'),subsession=null;
  const data=model.store(Date.now);
  const now=Date.now;
  let parking={};
  const guardInput=()=>Object.assign({visible,demo:false},parking);
  const reason=()=>drive(guardInput(),now());
  const allowed=()=>reason()===null;
  const startReason=()=>parked(guardInput(),now());
  const driving=()=>parking.car&&parking.car.value===10&&parking.speed&&parking.speed.value>0;
  const book=tripLog(ctx.dataDir,now);
  function record(key,value){parking[key]={value,at:now()};guard();}
  // Retain distinct gear sources so a positive indication cannot mask a contradictory one.
  const gears={};
  function gear(source,value){
    gears[source]={value,at:now()};
    const good=Object.keys(gears).map(k=>gears[k]).filter(x=>x.value&&now()-x.at<=12000);
    const contradiction=good.find(x=>x.value!=='P');
    parking.gear=contradiction||good.find(x=>x.value==='P')||{value:null,at:now()};guard();
  }
  const monitor=session({now,allowed,startAllowed:()=>startReason()===null,interval:()=>startReason()===null?5000:10000,onStart:()=>book.begin(),onStop:r=>book.end(r),onSample:s=>book.record(s,parking.speed&&parking.speed.value),createLink:async()=>{
    let lastTasuAt=null;
    const restricted=Object.assign({},ctx.signals,{call(proxy,method,params,timeout){
      const bytes=params&&params.udsData;
      if(!monitor.isEnabled()||!allowed()||method!=='sendTasuRequest'||!params||params.targetAddress!==0x78||params.serviceID!==0x22||params.subroutineID!==0||params.udsDataLength!==2||!bytes||bytes.length!==2||bytes[0]!==0xd8||bytes[1]!==0xcc)throw new Error('Heater status only; stopped or unsupported request');
      if(driving()&&lastTasuAt!==null&&now()-lastTasuAt<10000)throw new Error('No diagnostic transport retry in motion');
      lastTasuAt=now();return ctx.signals.call(proxy,method,params,timeout);
    }});
    const r=new ReadOnlyDiag(restricted,ctx.log,{gapMs:1000,silentAfter:2});await r.init();return r;
  }});
  function guard(){if(monitor.isEnabled()&&!allowed())monitor.stop('Пауза: '+reason());}
  const safety=[
    ['de.bmw.infotainment.vehicle.Vehicle2','1',{statusCarSpeed2(v){const x=v&&v.speedVehicleCentreOfGravity;record('speed',Number.isInteger(x)&&x>=0&&x<65535?x:null);}}],
    ['de.bmw.infrastructure.VehicleCondition','1',{VehicleCondition(v){record('car',fromValue(v,true));},vehicleConditionNoCrc(v){record('car',fromValue(v,true));}}],
    ['de.bmw.infotainment.lifecycle.lifecycle.Lifecycle','Front',{powerStateDetailed(v){record('power',powerOn(v));}}],
    ['de.bmw.infotainment.vehicle.CDS','1',{statusHandBrake(v){const x=v&&v.statusContactHandBrake;record('brake',x==='HANDBREMSE_ANGEZOGEN'||x===2?true:x==='HANDBREMSE_GELOEST'||x===1?false:null);}}],
    ['de.bmw.infrastructure.VehicleInformation','1',{statusGearboxDrive(v){const x=v&&v.statusActualStageDrive;gear('stage',({P:'P',R:'R',N:'N',D:'D',1:'P',2:'R',3:'N',4:'D'})[x]);},DataPowerTrain2(v){const x=Car.selectionOf(v&&v.statusGearSelectionDrive);gear('selection',x&&x.stage);}}],
    ['de.bmw.powertrain.Powertrain','1',{dataDisplayGearboxSecure(v){const x=Car.displayGearOf(v);gear('display',x&&x.stage);}}]
  ];
  function close(){
    const old=subsession;subsession=null;
    data.clear(); parking={};Object.keys(gears).forEach(k=>delete gears[k]);monitor.stop();
    if(old)old.subs.forEach(x=>{if(x&&x.shutdown)Promise.resolve(x.shutdown()).catch(()=>{});});
  }
  function sync(){
    if(!visible||!ctx.app){close();return;}
    if(subsession)return;
    const run=subsession={subs:[]};
    model.sources.forEach(([iface,instance,fields])=>{
      const handlers={};
      fields.forEach(f=>handlers[f]=v=>{if(subsession===run)data.handlers[f](v);});
      Promise.resolve(ctx.signals.watch(iface,instance,handlers,ctx.log,{pollMs:9000})).then(x=>{
        if(subsession!==run){if(x&&x.shutdown)Promise.resolve(x.shutdown()).catch(()=>{});}
        else run.subs.push(x);
      }).catch(()=>{});
    });
    safety.forEach(([iface,instance,fields])=>{
      const handlers={};Object.keys(fields).forEach(f=>handlers[f]=v=>{if(subsession===run)fields[f](v);});
      Promise.resolve(ctx.signals.watch(iface,instance,handlers,ctx.log,{pollMs:3000})).then(x=>{
        if(subsession!==run){if(x&&x.shutdown)Promise.resolve(x.shutdown()).catch(()=>{});}else run.subs.push(x);
      }).catch(()=>{});
    });
  }
  ctx.ui.onVisible((name,value)=>{if(name==='MAIN'){visible=value===true;sync();}});
  sync();
  const current=()=>Object.assign(data.snapshot(),display(monitor.snapshot()));
  function field(cv,label,value,x,y,unit,col) {
    text(cv,label,x,y,17,muted);
    text(cv,value==null?'—':String(value)+(unit||''),x,y+27,24,col||ink,{font:'bold'});
  }
  function pipe(cv,pts,on,color) {
    cv.polyline(pts,12,grey);
    if(!on)return;
    cv.polyline(pts,10,color);
    if(driving())return; // Static route and status lamps on the road; no animated dots.
    const lengths=[];let total=0;
    for(let i=1;i<pts.length;i++){const dx=pts[i][0]-pts[i-1][0],dy=pts[i][1]-pts[i-1][1];total+=Math.sqrt(dx*dx+dy*dy);lengths.push(total);}
    for(let dist=phase%30;dist<total;dist+=30){
      let j=0;while(j<lengths.length-1&&dist>lengths[j])j++;
      const begin=j?lengths[j-1]:0,l=lengths[j]-begin;if(l<=0)continue;
      const t=(dist-begin)/l,a=pts[j],b=pts[j+1];
      cv.circle(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,3.8,'#fff6df');
    }
  }
  function box(cv,x,y,w,h,label,sub,col){
    cv.roundRect(x,y,w,h,10,'#1c2b3a');cv.strokeRoundRect(x,y,w,h,10,2,col||grey);
    text(cv,label,x+w/2,y+26,22,ink,{align:'center',font:'bold'});
    text(cv,sub,x+w/2,y+53,19,col||muted,{align:'center'});
  }
  const tones={on:'#38e39c',off:'#8794a2',transition:'#ffb950',fault:'#ff5267',unknown:'#527ca0'};
  function lamp(cv,x,y,tone){cv.circle(x,y,10,'#10151d');cv.circle(x,y,7,tones[tone]||tones.unknown);}
  function chip(cv,x,y,label,st,size){lamp(cv,x,y-5,st.tone);text(cv,label+' '+st.label,x+15,y,size||17,tones[st.tone]||ink,{font:'bold'});}
  function draw(cv){
    const s=current(),ind=lamps(s),cabin=s.pumpPct>0&&s.valvePct===100,engine=s.pumpPct>0&&s.valvePct===0;
    card(cv,24,128,1000,308);card(cv,1040,128,536,308);
    // Functional schematic, not a workshop plumbing drawing; no inferred real movement.
    text(cv,'УСЛОВНАЯ СХЕМА КОНТУРА',42,154,17,muted);text(cv,format(guardInput(),now()),350,154,15,muted);
    const t=s.heaterTemp==null?'—':s.heaterTemp+' °C';
    pipe(cv,[[182,254],[262,254],[262,214],[405,214],[405,254],[536,254]],cabin||engine,warm);
    pipe(cv,[[536,254],[615,254],[615,204],[792,204]],cabin,warm);
    pipe(cv,[[536,254],[615,254],[615,333],[792,333]],engine,warm);
    pipe(cv,[[922,204],[980,204],[980,333]],cabin,cool);
    pipe(cv,[[922,333],[980,333]],engine,cool);
    pipe(cv,[[980,333],[980,389],[114,389],[114,290]],cabin||engine,cool);
    box(cv,58,200,124,90,'WEBASTO',t,tones[ind.heater.tone]);
    chip(cv,54,187,'',ind.heater,16);
    cv.circle(337,214,31,'#1c2b3a');cv.arc(337,214,29,31,0,360,(s.pumpFeedback==='Работает'||s.pumpPct>0)?cool:grey);
    for(let j=0;j<3;j++){const a=j*Math.PI*2/3+((s.pumpFeedback==='Работает'||s.pumpPct>0)&&!driving()?phase/12:0);cv.line(337,214,337+20*Math.cos(a),214+20*Math.sin(a),6,cabin||engine?cool:grey);}
    lamp(cv,286,172,ind.pump.tone);text(cv,'НАСОС',337,177,20,ink,{align:'center'});
    text(cv,ind.pump.label+(s.pumpPct==null?'':' · '+s.pumpPct+'%'),337,266,18,tones[ind.pump.tone],{align:'center'});
    cv.circle(536,254,31,'#1c2b3a');cv.arc(536,254,28,30,0,360,s.valveFeedback&&s.valveFeedback!=='Неизвестно'?warm:grey);
    if(s.valveFeedback==='Салон'||s.valvePct===100)cv.line(518,270,553,237,6,warm);
    else if(s.valveFeedback==='Двигатель'||s.valvePct===0)cv.line(518,237,553,270,6,warm);
    else text(cv,'?',536,264,29,muted,{align:'center'});
    lamp(cv,480,205,ind.valve.tone);text(cv,'КЛАПАН',536,210,20,ink,{align:'center'});
    text(cv,ind.valve.label,536,303,18,tones[ind.valve.tone],{align:'center'});
    box(cv,792,175,130,61,'МАЛЫЙ',s.valvePct===100?'ВЫБРАН':s.valvePct===0?'НЕ ВЫБРАН':'—',s.valvePct===100?tones.on:grey);lamp(cv,784,191,s.valvePct===100?'on':s.valvePct===0?'off':'unknown');
    box(cv,792,302,130,61,'БОЛЬШОЙ',s.valvePct===0?'ВЫБРАН':s.valvePct===100?'НЕ ВЫБРАН':'—',s.valvePct===0?tones.on:grey);lamp(cv,784,317,s.valvePct===0?'on':s.valvePct===100?'off':'unknown');
    text(cv,'Анимация по статусу IHKA; физический поток не измерен',42,408,16,muted);lamp(cv,48,425,'on');text(cv,'Активен / выбран',64,430,14,muted);lamp(cv,236,425,'off');text(cv,'Выключен',252,430,14,muted);lamp(cv,356,425,'transition');text(cv,'Пауза / положение',372,430,14,muted);lamp(cv,562,425,'fault');text(cv,'Ошибка',578,430,14,muted);lamp(cv,670,425,'unknown');text(cv,'Нет данных',686,430,14,muted);
    field(cv,'НАРУЖНЫЙ ВОЗДУХ',s.outside,1060,156,' °C',cool);
    field(cv,'ОЖ ДВИГАТЕЛЯ',s.coolant,1320,156,' °C',warm);
    field(cv,'ЗАРЯД АКБ',s.soc,1060,219,' %',cool);
    field(cv,'ПИТАНИЕ ОТОПИТЕЛЯ',s.voltage,1320,219,' В',cool);
    field(cv,'МОЩНОСТЬ НАГРЕВА',s.powerPct,1060,282,' %',warm);
    field(cv,'КЛАПАН · СТАТУС',s.valvePct,1320,282,' %',warm);
    chip(cv,1069,353,'Вент. горелки',ind.fan,16);text(cv,s.blowerRpm==null?'—':s.blowerRpm+' об/мин',1440,353,16,ink);
    chip(cv,1069,377,'Топл. насос',ind.fuel,16);text(cv,s.meterHz==null?'—':s.meterHz.toFixed(2)+' Гц',1440,377,16,ink);
    chip(cv,1069,401,'Свеча',ind.glow,16);text(cv,s.plugPwm==null?'—':s.plugPwm+' %',1440,401,16,ink);
    text(cv,'Фаза: '+(s.heaterCode==null?'—':'0x'+s.heaterCode.toString(16).toUpperCase())+' · '+(s.inhibit==null?'причина запрета неизвестна':s.inhibit),1060,425,15,muted);
    const log=book.summary();
    text(cv,(log.active?'ЗАПИСЬ ПОЕЗДКИ':'ПОСЛЕДНЯЯ ЗАПИСЬ')+' · замеров '+log.count+' · в движении '+log.moving,28,472,19,ink,{font:'bold'});
    const peak=log.maxPower==null?'—':log.maxPower+'%', temp=log.maxTemp==null?'—':log.maxTemp+' °C';
    text(cv,'Нагрев >0: '+log.heating+' из '+log.known+' замеров в движении · максимум '+peak+' / '+temp+(log.stored?'':' · только память'),28,500,18,muted);
  }
  return {
    title:'BMW · Webasto Monitor',
    status:()=> 'BMW · '+monitor.status()+' · только фактические данные',
    actions:()=>[
      {label:monitor.isEnabled()?'Остановить наблюдение':'Начать наблюдение',run(){if(monitor.isEnabled())monitor.stop();else if(startReason()!==null)monitor.stop(startReason());else monitor.start();}}
    ],
    tick(){const t=Date.now();if(t-lastRender<200)return false;lastRender=t;phase=(phase+8)%300;monitor.poll();const s=current(),key=JSON.stringify([s,monitor.status(),format(guardInput(),now()),book.summary()]);if(key===prior&&!( !driving()&&s.pumpPct>0&&(s.valvePct===0||s.valvePct===100)))return false;prior=key;return true;},
    draw
  };
}
mgu.run({start:ctx=>ui.start(ctx,create)});
module.exports={create};
