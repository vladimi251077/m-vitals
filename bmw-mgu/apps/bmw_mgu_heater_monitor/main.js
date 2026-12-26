'use strict';
const mgu=require('./kit/mgu');
const ui=require('./surface');
const model=require('./heater-model');
const {ReadOnlyDiag}=require('./kit/readonly-diag');
const {fromValue,powerOn}=require('./kit/condition');
const {session}=require('./read-session');
const {display}=require('./heater-status');
const {parked,format}=require('./parking-guard');
const Car=require('./kit/car');
const {colors,card,text}=ui;
const warm='#ffaf69', cool='#63bde4', ink='#e7f2ff', muted='#8297a9', grey='#3d5164';
function create(ctx,redraw) {
  let demo=false,stage=2,phase=0,prior='',lastRender=0,visible=ctx.ui.isVisible('MAIN'),subsession=null;
  const data=model.store(Date.now);
  const now=Date.now;
  let parking={};
  const guardInput=()=>Object.assign({visible,demo},parking);
  const reason=()=>parked(guardInput(),now());
  const allowed=()=>reason()===null;
  function record(key,value){parking[key]={value,at:now()};guard();}
  // Retain distinct gear sources so a positive indication cannot mask a contradictory one.
  const gears={};
  function gear(source,value){
    gears[source]={value,at:now()};
    const good=Object.keys(gears).map(k=>gears[k]).filter(x=>x.value&&now()-x.at<=12000);
    const contradiction=good.find(x=>x.value!=='P');
    parking.gear=contradiction||good.find(x=>x.value==='P')||{value:null,at:now()};guard();
  }
  const monitor=session({now,allowed,createLink:async()=>{
    const restricted=Object.assign({},ctx.signals,{call(proxy,method,params,timeout){
      const bytes=params&&params.udsData;
      if(!monitor.isEnabled()||!allowed()||method!=='sendTasuRequest'||!params||params.targetAddress!==0x78||params.serviceID!==0x22||params.subroutineID!==0||params.udsDataLength!==2||!bytes||bytes.length!==2||bytes[0]!==0xd8||bytes[1]!==0xcc)throw new Error('Heater status only; stopped or unsupported request');
      return ctx.signals.call(proxy,method,params,timeout);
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
    if(demo||!visible||!ctx.app){close();return;}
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
  const current=()=>demo?model.stages[stage]:Object.assign(data.snapshot(),display(monitor.snapshot()));
  function field(cv,label,value,x,y,unit,col) {
    text(cv,label,x,y,17,muted);
    text(cv,value==null?'—':String(value)+(unit||''),x,y+27,24,col||ink,{font:'bold'});
  }
  function pipe(cv,pts,on,color) {
    cv.polyline(pts,12,grey);
    if(!on)return;
    cv.polyline(pts,10,color);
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
  function draw(cv){
    const s=current(),cabin=demo?model.flowAllowed(s,'Cabin'):s.pumpPct>0&&s.valvePct===100,engine=demo?model.flowAllowed(s,'Engine'):s.pumpPct>0&&s.valvePct===0;
    card(cv,24,128,1000,308);card(cv,1040,128,536,308);
    // Functional schematic, not a workshop plumbing drawing; no inferred real movement.
    text(cv,'УСЛОВНАЯ СХЕМА КОНТУРА',42,154,17,muted);if(!demo)text(cv,format(guardInput(),now()),350,154,15,muted);
    const state=s.heaterState==null?'Нет данных':s.heaterState;
    const t=s.heaterTemp==null?'—':s.heaterTemp+' °C';
    pipe(cv,[[182,254],[262,254],[262,214],[405,214],[405,254],[536,254]],cabin||engine,warm);
    pipe(cv,[[536,254],[615,254],[615,204],[792,204]],cabin,warm);
    pipe(cv,[[536,254],[615,254],[615,333],[792,333]],engine,warm);
    pipe(cv,[[922,204],[980,204],[980,333]],cabin,cool);
    pipe(cv,[[922,333],[980,333]],engine,cool);
    pipe(cv,[[980,333],[980,389],[114,389],[114,290]],cabin||engine,cool);
    box(cv,58,200,124,90,'WEBASTO',t,s.heaterTemp==null?grey:warm);
    text(cv,state,194,315,17,s.heaterState==null?muted:warm,{align:'center'});
    cv.circle(337,214,31,'#1c2b3a');cv.arc(337,214,29,31,0,360,(s.pumpFeedback==='Работает'||s.pumpPct>0)?cool:grey);
    for(let j=0;j<3;j++){const a=j*Math.PI*2/3+((s.pumpFeedback==='Работает'||s.pumpPct>0)?phase/12:0);cv.line(337,214,337+20*Math.cos(a),214+20*Math.sin(a),6,cabin||engine?cool:grey);}
    text(cv,'НАСОС',337,177,17,ink,{align:'center'});
    text(cv,s.pumpFeedback==null?'Нет данных':s.pumpFeedback,337,266,16,muted,{align:'center'});
    cv.circle(536,254,31,'#1c2b3a');cv.arc(536,254,28,30,0,360,s.valveFeedback&&s.valveFeedback!=='Неизвестно'?warm:grey);
    if(s.valveFeedback==='Салон'||s.valvePct===100)cv.line(518,270,553,237,6,warm);
    else if(s.valveFeedback==='Двигатель'||s.valvePct===0)cv.line(518,237,553,270,6,warm);
    else text(cv,'?',536,264,29,muted,{align:'center'});
    text(cv,'КЛАПАН',536,210,17,ink,{align:'center'});
    text(cv,'Статус: '+(s.valveFeedback||'нет данных'),536,303,16,muted,{align:'center'});
    box(cv,792,175,130,61,'МАЛЫЙ',cabin?'Схема':s.flowCabin===false?'Неактивен':'Нет данных',cabin?warm:grey);
    box(cv,792,302,130,61,'БОЛЬШОЙ',s.coolant==null?'—':s.coolant+' °C',engine?warm:muted);
    text(cv,demo?'Демо: условный поток':'Анимация по статусу IHKA; фактический поток не измерен',42,418,16,muted);
    field(cv,'НАРУЖНЫЙ ВОЗДУХ',s.outside,1060,156,' °C',cool);
    field(cv,'ОЖ ДВИГАТЕЛЯ',s.coolant,1320,156,' °C',warm);
    field(cv,'ЗАРЯД АКБ',s.soc,1060,219,' %',cool);
    field(cv,'ПИТАНИЕ ОТОПИТЕЛЯ',s.voltage,1320,219,' В',cool);
    field(cv,'МОЩНОСТЬ НАГРЕВА',demo?null:s.powerPct,1060,282,' %',warm);
    field(cv,'КЛАПАН · СТАТУС',demo?s.valveCommand:s.valvePct,1320,282,demo?'':' %',warm);
    text(cv,'Насос: '+(s.pumpFeedback||'—')+' · вент.: '+(s.blowerRpm==null?'—':s.blowerRpm+' об/мин'),1060,358,18,ink);
    text(cv,'Фаза: '+(s.heaterCode==null?'—':'0x'+s.heaterCode.toString(16).toUpperCase())+' · '+(s.inhibit==null?'причина запрета неизвестна':s.inhibit),1060,394,17,muted);
  }
  return {
    title:'BMW · Webasto Monitor',
    status:()=>demo?'ДЕМО · '+model.stages[stage].label+' · значения симулированы, авто не управляется':'BMW · '+monitor.status()+' · серое / «—» = нет данных',
    actions:()=>[
      {label:monitor.isEnabled()?'Стоп IHKA':'Читать IHKA',run(){if(demo){demo=false;sync();return;}if(monitor.isEnabled())monitor.stop();else if(!allowed())monitor.stop(reason());else monitor.start();}},
      {label:'Демо (стенд)',run(){demo=true;stage=2;sync();}},
      {label:demo?'Этап: '+model.stages[stage].label:'Этап демо',run(){if(demo)stage=(stage+1)%model.stages.length;}}
    ],
    tick(){const t=Date.now();if(t-lastRender<200)return false;lastRender=t;phase=(phase+8)%300;if(!demo)monitor.poll();const s=current(),key=JSON.stringify([s,monitor.status(),demo?'':format(guardInput(),now())]);if(key===prior&&!model.flowAllowed(s,'Cabin')&&!model.flowAllowed(s,'Engine')&&!(s.pumpPct>0&&(s.valvePct===0||s.valvePct===100)))return false;prior=key;return true;},
    draw
  };
}
mgu.run({start:ctx=>ui.start(ctx,create)});
module.exports={create};
