'use strict';
// A display-independent view model. Never connects to an actual vehicle, writes to HUD or mirrors pixels.
// Future adapter must verify the live source, stock warning priority and safe overlay placement.
const LIMIT=3000;
const DIR={LEFT:'M240 335 V182 H130 M130 182 L166 146 M130 182 L166 218',RIGHT:'M240 335 V182 H350 M350 182 L314 146 M350 182 L314 218',STRAIGHT_ON:'M240 335 V145 M240 145 L204 181 M240 145 L276 181',UTURN_LEFT:'M245 335 V185 Q245 128 195 128 Q145 128 145 185 V255 M145 255 L119 223 M145 255 L171 223',UTURN_RIGHT:'M235 335 V185 Q235 128 285 128 Q335 128 335 185 V255 M335 255 L309 223 M335 255 L361 223'};
const SHADE={free:'#62dfa2',slow:'#ffd166',jam:'#ff696a'};
const UNITS={m:'м',km:'км',mi:'mi',yd:'yd',ft:'ft'};
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
function model(input, now) {
 if(!input || input.active!==true || input.reliable!==true || !Number.isFinite(now) || !Number.isFinite(input.at) || now<input.at || now-input.at>LIMIT) return null;
 if(input.source!=='CarPlay' && input.source!=='demo') return null;
 const t=input.turn;
 if(!t || !Object.hasOwn(UNITS,t.unit) || !/^\d{1,5}([.,]\d{1,2})?$/.test(String(t.dist))) return null;
 const direction=String(t.dir);
 const known=Object.hasOwn(DIR,direction)&&t.kind==='turn';
 // For an unsupported geometry show distance only, never guess a turn.
 const road=typeof t.road==='string'?t.road.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,30):'';
 const lanes=input.lanes && Array.isArray(input.lanes) && input.lanes.length<=4 && input.lanes.length>0 && input.lanes.every(x=>x&&['LEFT','RIGHT','STRAIGHT_ON'].includes(x.direction)&&typeof x.recommended==='boolean') && input.lanesConfirmed===true ? input.lanes.map(x=>({...x})):null;
 // Each segment is a validated explicit congestion observation, not inferred from route colors.
 const traffic=input.trafficConfirmed===true&&Array.isArray(input.traffic)&&input.traffic.length>0&&input.traffic.length<=3&&input.traffic.every(x=>Object.hasOwn(SHADE,x)) ? input.traffic.slice():null;
 return {source:input.source,distance:String(t.dist)+' '+UNITS[t.unit],road,path:known?DIR[direction]:null,lanes,traffic};
}
function render(input,now){
 const m=model(input,now), start='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="480" viewBox="0 0 800 480">';
 if(!m)return start+'</svg>';
 let out=start;
 if(m.source==='demo')out+='<text x="400" y="34" fill="#ffd166" font-size="24" font-family="sans-serif" text-anchor="middle">ДЕМО</text>';
 if(m.path)out+='<path d="'+m.path+'" stroke="#fff" stroke-width="14" stroke-linejoin="round" stroke-linecap="round" fill="none"/>';
 out+='<text x="465" y="238" fill="#fff" font-size="62" font-family="sans-serif" text-anchor="start">'+esc(m.distance)+'</text>';
 if(m.road)out+='<text x="465" y="280" fill="#fff" font-size="24" font-family="sans-serif" text-anchor="start">'+esc(m.road)+'</text>';
 if(m.lanes)out+=m.lanes.map((l,i)=>'<text x="'+(390+i*62)+'" y="360" fill="'+(l.recommended?'#fff':'#9ba6b2')+'" font-size="42" font-family="sans-serif" text-anchor="middle">'+({LEFT:'←',RIGHT:'→',STRAIGHT_ON:'↑'}[l.direction])+'</text>').join('');
 if(m.traffic)out+=m.traffic.map((c,i)=>'<path d="M'+(390+i*62)+' 405 h48" stroke="'+SHADE[c]+'" stroke-width="9" stroke-linecap="round" fill="none"/>').join('');
 return out+'</svg>';
}
module.exports={model,render};
