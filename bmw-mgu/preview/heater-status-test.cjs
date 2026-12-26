'use strict';
const assert=require('node:assert/strict');
const {decode,display}=require('../apps/bmw_mgu_heater_monitor/heater-status');
const {session}=require('../apps/bmw_mgu_heater_monitor/read-session');
const off=Buffer.from('62d8cc710000804400000000000000','hex');
const d=decode(off); assert.equal(d.heaterState,'Выключен / ожидание');assert.equal(d.voltage,12.8);assert.equal(d.heaterTemp,28);assert.equal(d.pumpPct,0);assert.equal(d.valvePct,0);assert.equal(d.powerPct,0);
const off2=decode(Buffer.from('62d8cc710000814500000000000000','hex'));assert.equal(off2.voltage,12.9);assert.equal(off2.heaterTemp,29);
const active=Buffer.from(off);active[3]=0x8b;active[7]=124;active[11]=6;active[12]=8;active[13]=100;active[14]=10; const a=decode(active);assert.equal(a.pumpPct,80);assert.equal(a.valvePct,100);assert.equal(a.powerPct,100);assert.equal(a.heaterTemp,84);assert.equal(display(a).valveFeedback,'Малый · 100 %');assert.equal(display(a).flowCabin,undefined);
const invalid=Buffer.from(active);invalid[6]=255;invalid[7]=254;invalid[12]=14;invalid[13]=254;invalid[14]=15;const b=decode(invalid);for(const k of ['voltage','heaterTemp','pumpPct','valvePct','powerPct'])assert.equal(b[k],null);
assert.equal(decode(off.slice(0,14)),null);assert.equal(decode(Buffer.from('7f2231','hex')),null);assert.equal(decode(Buffer.from('62d8cd710000894700000000000000','hex')),null);
async function test(){let now=1000,allow=false,reads=0,cancels=0,reply=off,created=0;const m=session({now:()=>now,allowed:()=>allow,createLink:async()=>{created++;return{available:true,cancel(){cancels++;},async read(ecu,did,t){assert.equal(ecu,0x78);assert.equal(did,0xd8cc);assert.equal(t,3000);reads++;return reply;}};}});
assert.equal(m.start(),false);await m.poll();assert.equal(reads,0);assert.equal(created,0);
allow=true;assert.equal(m.start(),true);await m.poll();assert.equal(reads,1);assert.equal(m.snapshot().heaterTemp,28);await m.poll();assert.equal(reads,1);
now+=5000;reply=active;await m.poll();assert.equal(m.snapshot().valvePct,100);allow=false;await m.poll();assert.equal(m.isEnabled(),false);assert.equal(m.snapshot(),null);assert.ok(cancels>0);
allow=true;assert.equal(m.start(),true);reply=null;await m.poll();now+=5000;await m.poll();assert.equal(m.isEnabled(),false);assert.equal(m.snapshot(),null);
assert.equal(m.start(),true);reply=Buffer.from(off);reply[6]=117;await m.poll();assert.equal(m.isEnabled(),false);assert.equal(m.snapshot(),null);
assert.equal(m.start(),true);reply=off;await m.poll();now+=15*60*1000;await m.poll();assert.equal(m.isEnabled(),false);console.log('PASS: synthetic off/active/invalid, bounded polling, manual start, parked guard, low voltage and timeout stop, no flow claim');}
test().catch(e=>{console.error(e);process.exit(1)});
