'use strict';
const mgu=require('./kit/mgu');
const ui=require('./surface');
const model=require('./heater-model');
const {colors,card,text}=ui;
const warm='#ffaf69', cool='#63bde4', ink='#e7f2ff', muted='#8297a9', grey='#3d5164';
function create(ctx,redraw) {
  let demo=false,stage=2,phase=0,prior='',lastRender=0,visible=ctx.ui.isVisible('MAIN'),subsession=null;
  const data=model.store(Date.now);
  function close(){
    const old=subsession;subsession=null;
    data.clear();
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
  }
  ctx.ui.onVisible((name,value)=>{if(name==='MAIN'){visible=value===true;sync();}});
  sync();
  const current=()=>demo?model.stages[stage]:data.snapshot();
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
    const s=current(),cabin=model.flowAllowed(s,'Cabin'),engine=model.flowAllowed(s,'Engine');
    card(cv,24,128,1000,308);card(cv,1040,128,536,308);
    // Functional schematic, not a workshop plumbing drawing; no inferred real movement.
    text(cv,'УСЛОВНАЯ СХЕМА КОНТУРА',42,154,17,muted);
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
    cv.circle(337,214,31,'#1c2b3a');cv.arc(337,214,29,31,0,360,s.pumpFeedback==='Работает'?cool:grey);
    for(let j=0;j<3;j++){const a=j*Math.PI*2/3+(s.pumpFeedback==='Работает'?phase/12:0);cv.line(337,214,337+20*Math.cos(a),214+20*Math.sin(a),6,cabin||engine?cool:grey);}
    text(cv,'НАСОС',337,177,17,ink,{align:'center'});
    text(cv,s.pumpFeedback==null?'Нет данных':s.pumpFeedback,337,266,16,muted,{align:'center'});
    cv.circle(536,254,31,'#1c2b3a');cv.arc(536,254,28,30,0,360,s.valveFeedback&&s.valveFeedback!=='Неизвестно'?warm:grey);
    if(s.valveFeedback==='Салон')cv.line(518,270,553,237,6,warm);
    else if(s.valveFeedback==='Двигатель')cv.line(518,237,553,270,6,warm);
    else text(cv,'?',536,264,29,muted,{align:'center'});
    text(cv,'КЛАПАН',536,210,17,ink,{align:'center'});
    text(cv,'Факт: '+(s.valveFeedback||'нет данных'),536,303,16,muted,{align:'center'});
    box(cv,792,175,130,61,'САЛОН',cabin?'Поток':s.flowCabin===false?'Нет потока':'Нет данных',cabin?warm:grey);
    box(cv,792,302,130,61,'ДВИГАТЕЛЬ',s.coolant==null?'—':s.coolant+' °C',engine?warm:muted);
    text(cv,'Поток показывается только по данным о циркуляции',42,418,16,muted);
    field(cv,'НАРУЖНЫЙ ВОЗДУХ',s.outside,1060,156,' °C',cool);
    field(cv,'ОЖ ДВИГАТЕЛЯ',s.coolant,1320,156,' °C',warm);
    field(cv,'ЗАРЯД АКБ',s.soc,1060,219,' %',cool);
    field(cv,'НАПРЯЖЕНИЕ',s.voltage,1320,219,' В',cool);
    field(cv,'ВХОД / ВЫХОД ОЖ',s.inlet==null||s.outlet==null?null:s.inlet+' / '+s.outlet,1060,282,' °C',warm);
    field(cv,'КЛАПАН · КОМАНДА',s.valveCommand,1320,282,'',warm);
    text(cv,'Насос: команда '+(s.pumpCommand||'—')+' · факт '+(s.pumpFeedback||'—'),1060,358,18,ink);
    text(cv,'Запрет: '+(s.inhibit==null?'нет данных':s.inhibit),1060,394,19,muted);
  }
  return {
    title:'BMW · Webasto Monitor',
    status:()=>demo?'ДЕМО · '+model.stages[stage].label+' · значения симулированы, авто не управляется':'BMW · только чтение · серое / «—» = нет свежих данных',
    actions:()=>[
      {label:'BMW — чтение',run(){demo=false;sync();}},
      {label:'Демо (стенд)',run(){demo=true;stage=2;sync();}},
      {label:demo?'Этап: '+model.stages[stage].label:'Этап демо',run(){if(demo)stage=(stage+1)%model.stages.length;}}
    ],
    tick(){const t=Date.now();if(t-lastRender<200)return false;lastRender=t;phase=(phase+8)%300;const s=current(),key=JSON.stringify(s);if(key===prior&&!model.flowAllowed(s,'Cabin')&&!model.flowAllowed(s,'Engine'))return false;prior=key;return true;},
    draw
  };
}
mgu.run({start:ctx=>ui.start(ctx,create)});
module.exports={create};
