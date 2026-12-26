'use strict';
const {decode}=require('./heater-status');
// Explicit, short local diagnostic session. Never auto-start, never retry indefinitely.
function session(o){
  let enabled=false,link=null,init=null,gen=0,busy=false,next=0,lastSentAt=null,until=0,last=null,lastAt=0,misses=0,state='Чтение выключено';
  function stop(reason){const was=enabled;enabled=false;gen++;last=null;lastAt=0;if(link)link.cancel();state=reason||'Чтение выключено';if(was&&o.onStop)o.onStop(state);}
  function start(){if(!(o.startAllowed||o.allowed)()){stop('Нужны свежие данные стоянки');return false;}if(busy)return false;enabled=true;gen++;next=0;lastSentAt=null;until=o.now()+15*60*1000;misses=0;state='Ожидаем IHKA';if(o.onStart)o.onStart();return true;}
  function interval(){return o.interval?Math.max(5000,Math.min(15000,o.interval())):5000;}
  async function poll(){
    if(!enabled)return;
    if(!o.allowed()||o.now()>=until){stop('Пауза: условия чтения не подтверждены / время истекло');return;}
    if(busy||o.now()<next||(lastSentAt!==null&&o.now()-lastSentAt<interval()))return;
    busy=true;const g=gen;
    try{
      if(!link){if(!init)init=Promise.resolve().then(o.createLink);link=await init;}
      if(!enabled||g!==gen||!o.allowed())return;
      if(!link.available){stop('IHKA: диагностический интерфейс недоступен');return;}
      lastSentAt=o.now();const uds=await link.read(0x78,0xd8cc,3000);
      if(!enabled||g!==gen)return;
      if(!o.allowed()){stop('Пауза: условия чтения не подтверждены');return;}
      const s=decode(uds);
      if(s){if(s.voltage===null||s.voltage<11.8){stop('Пауза: питание низкое / неизвестно');return;}last=s;lastAt=o.now();misses=0;state='IHKA · статус отопителя';if(o.onSample)o.onSample(s);}
      else{last=null;lastAt=0;misses++;state='IHKA: нет свежего ответа';if(misses>=2)stop('IHKA: остановлено после двух ошибок');}
    }catch(e){if(enabled&&g===gen){init=null;link=null;stop('IHKA: чтение недоступно');}}
    finally{busy=false;next=o.now()+interval();}
  }
  return {start,stop,poll,isEnabled:()=>enabled,status:()=>state,snapshot:()=>enabled&&last&&o.now()-lastAt<=18000?last:null};
}
module.exports={session};
