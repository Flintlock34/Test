{
const $=i=>document.getElementById(i);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);

/* ---- lokaler Speicher (IndexedDB): Anlagen + Fotos ---- */
let idbP=null;
const idb=()=>idbP||(idbP=new Promise((res,rej)=>{
 const r=indexedDB.open('anlagen-doku',1);
 r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('objekte',{keyPath:'id'});d.createObjectStore('fotos')};
 r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);
}));
function tx(store,mode,fn){
 return idb().then(d=>new Promise((res,rej)=>{
  const t=d.transaction(store,mode),r=fn(t.objectStore(store));let out;
  if(r&&'onsuccess' in r)r.onsuccess=()=>{out=r.result};
  t.oncomplete=()=>res(out);t.onerror=t.onabort=()=>rej(t.error||new Error('Speicherfehler'));
 }));
}
const listeners=new Set();
async function emit(){
 const all=await tx('objekte','readonly',s=>s.getAll());
 const snap={docs:(all||[]).map(x=>({id:x.id,data:()=>x}))};
 listeners.forEach(fn=>fn(snap));
}
const localDB={
 doc(path){const id=path.split('/')[1];return{
  set:o=>tx('objekte','readwrite',s=>s.put({...o,id})).then(emit),
  update:patch=>tx('objekte','readwrite',s=>{const g=s.get(id);g.onsuccess=()=>{if(g.result)s.put(Object.assign(g.result,patch,{id}))};}).then(emit),
  delete:()=>tx('objekte','readwrite',s=>s.delete(id)).then(emit)
 }},
 collection(){return{onSnapshot(fn,err){listeners.add(fn);emit().catch(e=>err&&err(e));return()=>listeners.delete(fn)}}}
};
const urls=new Map();
const localAssets={
 async upload(blob){const id=nid();await tx('fotos','readwrite',s=>s.put(blob,id));return{id}},
 put:(id,blob)=>tx('fotos','readwrite',s=>s.put(blob,id)),
 get:id=>tx('fotos','readonly',s=>s.get(id)),
 async delete(id){await tx('fotos','readwrite',s=>s.delete(id));const u=urls.get(id);urls.delete(id);if(u)URL.revokeObjectURL(await u)}
};
function blobUrl(id){
 if(!urls.has(id))urls.set(id,localAssets.get(id).then(b=>b?URL.createObjectURL(b):'').catch(()=>''));
 return urls.get(id);
}
function hydrate(root){root.querySelectorAll('img[data-blob]').forEach(async i=>{const u=await blobUrl(i.dataset.blob);if(u)i.src=u})}

/* ---- Inhalte ---- */
const ORTE=['Vorraum','Küche','Bad / WC','Abstellraum','Steigschacht','Gang / Stiegenhaus','Keller','Unbekannt'];
const DEF=[
 {k:'s1',t:'Heizungsanlage',hint:'Zentrale Wärmeerzeugung der Anlage.',f:[
  {k:'v',m:1,o:['Gas','Öl','Fernwärme','Wärmepumpe','Pellets / Biomasse','Gasetagenheizung je Wohnung','Elektro','Sonstige']},
  {k:'ort',tx:'Standort Heizraum / Übergabestation'}]},
 {k:'s2',t:'Warmwasser',hint:'Mehrfachauswahl, wenn es gemischt ist.',f:[
  {k:'v',m:1,o:['Zentral','Elektrospeicher (Boiler)','E-Durchlauferhitzer','Gastherme / Gas-DLE','Wohnungsstation','Wärmepumpenboiler']},
  {k:'z',l:'Zirkulation',o:['Ja','Nein','Unbekannt']}]},
 {k:'s3',t:'Heizkörperventile',f:[
  {k:'v',m:1,o:['Danfoss','Herz','Heimeier','Oventrop','TA','Comap','Sonstige']},
  {k:'typ',tx:'Modell / Gewinde / Kopf (z. B. RA-N, M30 × 1,5)'}]},
 {k:'s4',t:'Wohnungsabsperrungen',sub:[
  {h:'Heizung',c:'hz',f:[{k:'hzo',l:'Wo',m:1,o:ORTE},{k:'hzt',l:'Typ',m:1,o:['Kugelhahn','Schrägsitzventil','Strangregulierventil','Am Verteiler','Sonstige']}]},
  {h:'Wasser',c:'ws',f:[{k:'wso',l:'Wo',m:1,o:ORTE},{k:'wst',l:'Typ',m:1,o:['Kugelhahn','Schrägsitzventil','Beim Wasserzähler','Sonstige']}]}]},
 {k:'s5',t:'Schlüssel',hint:'Tresor-Codes bitte nicht hier eintragen.',f:[
  {k:'v',o:['Schlüsseltresor vor Ort','Schlüssel in der Firma','Bei Hausverwaltung / Hausbetreuung','Kein Zugang hinterlegt']},
  {k:'ort',tx:'Standort Tresor / Schlüsselnummer in der Firma'}]}
];
const fieldsOf=d=>d.sub?d.sub.flatMap(s=>s.f):d.f;
const flabel=(d,f)=>{const u=d.sub&&d.sub.find(u=>u.f.includes(f));return (u?u.h+' ':'')+(f.tx||f.l||'')};
let db=null,assets=null,docs=new Map(),cur=null,tab='',pend=new Set(),tmr=null,saving=false,loaded=false,lbIdx=0,lbSec=null,lbObj=null,lbKey=null;

const st=t=>{$('st').textContent=t};
const toast=t=>{const e=$('toast');e.textContent=t;e.classList.add('on');clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove('on'),2600)};
const sec=(o,k)=>o[k]||(o[k]={});
const secDone=(s,d)=>!!s&&(fieldsOf(d).some(f=>Array.isArray(s[f.k])?s[f.k].length:s[f.k])||!!(s.n||'').trim()||!!(s.p||[]).length);
const fmt=t=>t?new Date(t).toLocaleDateString('de-AT',{day:'numeric',month:'short',year:'numeric'}):'';
const stiegen=o=>(o.stl||[]).filter(id=>o['x_'+id]&&typeof o['x_'+id]==='object').map(id=>({id,x:o['x_'+id]}));
const tgt=()=>tab?cur['x_'+tab]:cur;
const skey=sk=>tab?'x_'+tab:sk;
const done=(o,d)=>secDone(o[d.k],d)||stiegen(o).some(s=>secDone(s.x[d.k],d));
const photoIds=o=>DEF.flatMap(d=>[...((o[d.k]?.p)||[]),...stiegen(o).flatMap(s=>(s.x[d.k]?.p)||[])]).map(p=>p.id);
const photoCount=o=>photoIds(o).length;
const vals=(s,d)=>fieldsOf(d).map(f=>{const v=Array.isArray(s?.[f.k])?s[f.k].join(', '):(s?.[f.k]||'');return v?[flabel(d,f),v]:null}).filter(Boolean);

/* ---- Liste ---- */
function renderList(){
 const q=$('q').value.trim().toLowerCase();
 const all=[...docs.values()].sort((a,b)=>(a.plz||'~').localeCompare(b.plz||'~','de',{numeric:true})||(a.name||'').localeCompare(b.name||'','de'));
 const rows=all.filter(o=>!q||[o.name,o.plz,o.hv,o.kontakt].join(' ').toLowerCase().includes(q));
 $('leg').hidden=!all.length;
 if(!loaded){$('list').innerHTML='<p style="color:var(--mute)">Lade Anlagen…</p>';return}
 if(!all.length){$('list').innerHTML=`<div class="empty"><h2>Noch keine Anlage erfasst</h2><p>Leg die erste Wohnanlage an und tipp dich durch die fünf Punkte: Heizungsanlage, Warmwasser, Heizkörperventile, Absperrungen in den Wohnungen und Schlüssel. Bei mehreren Stiegen erfasst du pro Stiege nur, was anders ist. Fotos gehen direkt mit der Handykamera.</p>${db?'<button class="btn" onclick="document.getElementById(\'new\').click()">Erste Anlage anlegen</button>':''}</div>`;return}
 if(!rows.length){$('list').innerHTML='<p style="color:var(--mute)">Keine Anlage passt zur Suche.</p>';return}
 $('list').innerHTML=rows.map(o=>{
  const n=photoCount(o),ns=stiegen(o).length;
  return `<a class="it" href="#a-${esc(o.id)}"><h3>${esc(o.name||'Ohne Adresse')}</h3>
  <div class="seg" aria-label="${DEF.filter(d=>done(o,d)).length} von 5 dokumentiert">${DEF.map(d=>`<i class="${done(o,d)?'on':''}"></i>`).join('')}</div>
  <div class="m">${esc([o.plz&&'PLZ '+o.plz,o.hv,ns?ns+(ns>1?' Stiegen':' Stiege'):'',n?n+' Fotos':'',o.u?'zuletzt '+fmt(o.u):''].filter(Boolean).join(' · '))}</div></a>`}).join('');
}

/* ---- Detail ---- */
function chips(f,s,sk){
 const val=s[f.k];
 return `<div class="fl">${f.l?`<span>${esc(f.l)}</span>`:''}<div class="chips">${f.o.map(o=>{
  const on=f.m?(val||[]).includes(o):val===o;
  return `<button class="chip" data-s="${sk}" data-f="${f.k}" data-m="${f.m?1:0}" data-v="${esc(o)}" aria-pressed="${on}">${esc(o)}</button>`}).join('')}</div></div>`;
}
function field(f,s,sk){
 if(f.tx)return `<label class="f fl">${esc(f.tx)}<input data-s="${sk}" data-f="${f.k}" value="${esc(s[f.k]||'')}"></label>`;
 return chips(f,s,sk);
}
function photos(s,sk){
 const p=s.p||[];
 return `<div class="ph" id="ph-${sk}">${p.map((x,i)=>`<button class="t" data-ph="${sk}" data-i="${i}" aria-label="Foto ${i+1} öffnen"><img data-blob="${esc(x.id)}" alt="${esc(x.c||'Foto')}">${x.c?`<span>${esc(x.c)}</span>`:''}</button>`).join('')}
 ${assets?`<label class="add"><input type="file" accept="image/*" multiple data-up="${sk}"><b>+</b>Foto</label>`:''}</div>`;
}
function form(d,s){
 return `${d.sub?`<div class="sub">${d.sub.map(u=>`<div><h3 class="${u.c}">${u.h}</h3>${u.f.map(f=>field(f,s,d.k)).join('')}</div>`).join('')}</div>`:d.f.map(f=>field(f,s,d.k)).join('')}
  <label class="f fl">Anmerkungen${tab?' zu dieser Stiege':''}<textarea data-s="${d.k}" data-f="n">${esc(s.n||'')}</textarea></label>
  ${photos(s,d.k)}`;
}
function badge(d){
 if(!tab)return secDone(cur[d.k],d)?'<span class="ok">erfasst</span>':'<span class="no">offen</span>';
 return cur['x_'+tab]?.[d.k]?'<span class="ok">abweichend</span>':'<span class="no">wie ganze Anlage</span>';
}
function devNote(d){
 const l=stiegen(cur).filter(s=>s.x[d.k]);
 if(!l.length)return '';
 return `<p class="dev">Abweichend in: ${l.map(s=>`<button class="lnk" data-tab="${esc(s.id)}">${esc(s.x.name||'Stiege')}</button>`).join(', ')}</p>`;
}
function renderDet(){
 const o=cur;const v=$('det-v');
 if(!o){v.innerHTML='<div class="top"><button class="back" data-back>‹ Alle Anlagen</button></div><p>Diese Anlage gibt es nicht (mehr).</p>';return}
 const sl=stiegen(o);if(tab&&!sl.some(s=>s.id===tab))tab='';
 const x=tab?o['x_'+tab]:null;
 const y=scrollY;
 v.innerHTML=`<div class="top"><button class="back" data-back>‹ Alle Anlagen</button><button class="btn alt" id="cp">Zusammenfassung kopieren</button></div>
 <input id="adr" data-t="name" placeholder="Adresse, z. B. Simmeringer Hauptstraße 12" value="${esc(o.name||'')}" aria-label="Adresse">
 <div class="grid" style="margin-top:14px">
  <label class="f">PLZ<input data-t="plz" value="${esc(o.plz||'')}" placeholder="z. B. 1110" inputmode="numeric" maxlength="5"></label>
  <label class="f">Hausverwaltung<input data-t="hv" value="${esc(o.hv||'')}"></label>
  <label class="f">Hausbetreuung / Kontakt vor Ort<input data-t="kontakt" value="${esc(o.kontakt||'')}"></label>
 </div>
 ${sl.length?`<div class="tabs" role="tablist" aria-label="Stiegen">
   <button role="tab" data-tab="" aria-selected="${!tab}">Ganze Anlage</button>
   ${sl.map(s=>{const n=DEF.filter(d=>s.x[d.k]).length;return `<button role="tab" data-tab="${esc(s.id)}" aria-selected="${tab===s.id}">${esc(s.x.name||'Stiege')}${n?`<small>${n}</small>`:''}</button>`}).join('')}
   ${db?'<button class="addst" data-addst>+ Stiege</button>':''}</div>`
 :(db?`<div class="stnew"><span>Mehrere Stiegen mit unterschiedlicher Ausführung?</span><input id="stn" type="number" min="1" max="60" inputmode="numeric" placeholder="Anzahl" aria-label="Anzahl Stiegen"><button class="btn alt" data-mkst>Stiegen anlegen</button></div>`:'')}
 ${x?`<div class="stbar"><label class="f">Bezeichnung<input id="stname" value="${esc(x.name||'')}" placeholder="z. B. Stiege 3 / Hoftrakt"></label><button class="del" id="strm">Stiege löschen</button></div>
  <p class="hint">Hier nur eintragen, was bei dieser Stiege anders ist. Alles andere gilt wie bei der ganzen Anlage.</p>`:''}
 ${DEF.map(d=>{
  let body;
  if(!tab)body=form(d,cur[d.k]||{})+devNote(d);
  else if(x[d.k])body=form(d,x[d.k])+`<button class="lnk" data-reset="${d.k}" style="margin-top:10px">Wieder wie ganze Anlage</button>`;
  else{const vs=vals(cur[d.k],d);body=`<div class="same"><div>${vs.length?vs.map(([l,v])=>`<div><span>${esc(l||'Auswahl')}:</span> ${esc(v)}</div>`).join(''):'<div>Für die ganze Anlage noch nichts erfasst.</div>'}</div><button class="btn alt" data-ovr="${d.k}">Für diese Stiege abweichend erfassen</button></div>`}
  return `<section class="sec" id="sec-${d.k}"><h2>${esc(d.t)} <span id="b-${d.k}">${badge(d)}</span></h2>${!tab&&d.hint?`<p class="hint">${esc(d.hint)}</p>`:''}${body}</section>`}).join('')}
 <div class="foot"><span>Angelegt ${esc(fmt(o.c))} · zuletzt geändert ${esc(fmt(o.u))}</span><button class="del" id="rm">Anlage löschen</button></div>`;
 hydrate(v);
 scrollTo(0,y);
}
function badges(){if(cur)DEF.forEach(d=>{const b=$('b-'+d.k);if(b)b.innerHTML=badge(d)})}

/* ---- Speichern ---- */
function mark(k){pend.add(k);cur.u=Date.now();st('Speichert…');clearTimeout(tmr);tmr=setTimeout(flush,500)}
async function flush(){
 if(!db||!cur||!pend.size)return;
 if(saving){clearTimeout(tmr);tmr=setTimeout(flush,400);return}
 saving=true;const id=cur.id,patch={u:cur.u};pend.forEach(k=>patch[k]=cur[k]===undefined?'':cur[k]);pend.clear();
 try{await db.doc('objekte/'+id).update(structuredClone(patch));st(pend.size?'Speichert…':'Gespeichert')}
 catch(e){console.log('save',e);st('Nicht gespeichert');toast('Speichern fehlgeschlagen – Speicherplatz am Gerät prüfen.');Object.keys(patch).forEach(k=>k!=='u'&&pend.add(k))}
 saving=false;if(pend.size){clearTimeout(tmr);tmr=setTimeout(flush,1500)}
}
addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'&&pend.size){clearTimeout(tmr);flush()}});

/* ---- Stiegen ---- */
function addStiegen(n){
 const sl=stiegen(cur);let first=null;
 const used=new Set(sl.map(s=>s.x.name));let k=sl.length;
 cur.stl=(cur.stl||[]).filter(id=>cur['x_'+id]);
 for(let i=0;i<n;i++){
  let nm;do{nm='Stiege '+(++k)}while(used.has(nm));
  const id=nid().slice(-8)+i;cur.stl.push(id);cur['x_'+id]={name:nm};mark('x_'+id);first??=id;
 }
 mark('stl');return first;
}
async function dropPhotos(s){for(const d of DEF)for(const p of (s?.[d.k]?.p||[]))try{await assets?.delete(p.id)}catch(e){}}

/* ---- Fotos ---- */
async function shrink(file){
 try{
  const bm=await createImageBitmap(file,{imageOrientation:'from-image'});
  const r=Math.min(1,1800/Math.max(bm.width,bm.height));
  const c=document.createElement('canvas');c.width=Math.round(bm.width*r);c.height=Math.round(bm.height*r);
  c.getContext('2d').drawImage(bm,0,0,c.width,c.height);
  return await new Promise(res=>c.toBlob(b=>res(b||file),'image/jpeg',.82));
 }catch(e){return file}
}
async function upload(sk,files){
 if(!assets||!cur)return;
 const o=cur,obj=tgt(),key=skey(sk),box=$('ph-'+sk),list=[...files];
 const ph=document.createElement('div');ph.className='up';ph.textContent=`Lade 0/${list.length}…`;box.insertBefore(ph,box.querySelector('label.add'));
 let k=0;
 for(const f of list){
  try{
   const b=await shrink(f);
   const r=await assets.upload(b);
   const s=sec(obj,sk);(s.p||(s.p=[])).push({id:r.id,c:'',t:Date.now()});
   if(o===cur)mark(key);
  }catch(e){console.log('upload',e);toast(e?.message||'Foto konnte nicht gespeichert werden.')}
  ph.textContent=`Lade ${++k}/${list.length}…`;
 }
 if(o===cur){renderDet();badges()}
}
function openLb(sk,i){lbSec=sk;lbObj=tgt();lbKey=skey(sk);lbIdx=i;showLb();$('lb').showModal()}
function showLb(){
 const p=(lbObj?.[lbSec]?.p)||[];if(!p.length){$('lb').close();return}
 lbIdx=(lbIdx+p.length)%p.length;const x=p[lbIdx];
 $('lbi').removeAttribute('src');blobUrl(x.id).then(u=>{if(u&&lbObj?.[lbSec]?.p?.[lbIdx]?.id===x.id)$('lbi').src=u});
 $('lbi').alt=x.c||'Foto';$('lbc').value=x.c||'';
 $('lbp').disabled=$('lbn').disabled=p.length<2;$('lbd').hidden=!db;
}
$('lbp').onclick=()=>{lbIdx--;showLb()};$('lbn').onclick=()=>{lbIdx++;showLb()};
$('lbx').onclick=()=>$('lb').close();
$('lb').addEventListener('close',()=>{if(cur)renderDet()});
$('lb').addEventListener('keydown',e=>{if(e.target.id==='lbc')return;if(e.key==='ArrowLeft'){lbIdx--;showLb()}if(e.key==='ArrowRight'){lbIdx++;showLb()}});
$('lbc').addEventListener('input',e=>{const x=lbObj?.[lbSec]?.p?.[lbIdx];if(x){x.c=e.target.value;mark(lbKey)}});
$('lbd').onclick=()=>ask('Foto löschen?','Das Foto wird aus dieser Anlage entfernt.',async()=>{
 const p=lbObj[lbSec].p,[x]=p.splice(lbIdx,1);mark(lbKey);
 try{await assets?.delete(x.id)}catch(e){}
 if(p.length)showLb();else $('lb').close();badges();
},'Löschen');

/* ---- Bestätigen ---- */
let cfFn=null;
function ask(t,m,fn,yes){$('cft').textContent=t;$('cfm').textContent=m;$('cfy').textContent=yes||'Löschen';cfFn=fn;$('cf').showModal()}
$('cfn').onclick=()=>$('cf').close();
$('cfy').onclick=async()=>{$('cf').close();const f=cfFn;cfFn=null;f&&await f()};

/* ---- Zusammenfassung ---- */
function block(L,s,d,ind){
 vals(s,d).forEach(([l,v])=>L.push(ind+(l||'Auswahl')+': '+v));
 if((s?.n||'').trim())L.push(ind+'Anmerkung: '+s.n.trim());
 if((s?.p||[]).length)L.push(ind+'Fotos: '+s.p.length);
}
function summary(o){
 const L=[o.name||'Ohne Adresse',[o.plz&&'PLZ '+o.plz,o.hv&&'HV: '+o.hv,o.kontakt&&'Kontakt: '+o.kontakt].filter(Boolean).join(' · '),''];
 const sl=stiegen(o);
 DEF.forEach(d=>{L.push(d.t.toUpperCase()+(sl.length?' (ganze Anlage)':''));block(L,o[d.k],d,'  ');if(!secDone(o[d.k],d))L.push('  – noch offen –');
  sl.filter(s=>s.x[d.k]).forEach(s=>{L.push('  › '+(s.x.name||'Stiege')+' abweichend:');block(L,s.x[d.k],d,'    ')});L.push('')});
 return L.join('\n');
}

/* ---- Events ---- */
const V=$('det-v');
V.addEventListener('input',e=>{
 const t=e.target;if(!cur)return;
 if(t.dataset.t){cur[t.dataset.t]=t.value;mark(t.dataset.t);return}
 if(t.id==='stname'&&tab){cur['x_'+tab].name=t.value;mark('x_'+tab);const b=V.querySelector(`.tabs [data-tab="${CSS.escape(tab)}"]`);if(b&&b.firstChild)b.firstChild.textContent=t.value||'Stiege';return}
 if(t.dataset.s){sec(tgt(),t.dataset.s)[t.dataset.f]=t.value;mark(skey(t.dataset.s));badges()}
});
V.addEventListener('change',e=>{const t=e.target;if(t.dataset.up&&t.files.length){upload(t.dataset.up,t.files);t.value=''}});
V.addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.hasAttribute('data-back')){location.hash='';return}
 if(b.hasAttribute('data-tab')){tab=b.dataset.tab;renderDet();V.querySelector('.tabs')?.scrollIntoView({block:'start'});return}
 if(!cur)return;
 if(b.classList.contains('chip')){
  if(!db){toast('Speichern nicht verfügbar.');return}
  const s=sec(tgt(),b.dataset.s),k=b.dataset.f,v=b.dataset.v;
  if(b.dataset.m==='1'){const a=s[k]||(s[k]=[]);const i=a.indexOf(v);i<0?a.push(v):a.splice(i,1);b.setAttribute('aria-pressed',i<0)}
  else{s[k]=s[k]===v?'':v;b.parentNode.querySelectorAll('.chip').forEach(c=>c.setAttribute('aria-pressed',c.dataset.v===s[k]))}
  mark(skey(b.dataset.s));badges();return}
 if(b.hasAttribute('data-mkst')){const n=Math.max(1,Math.min(60,parseInt($('stn').value,10)||0));if(!$('stn').value){$('stn').focus();toast('Anzahl der Stiegen eingeben');return}
  addStiegen(n);tab='';renderDet();toast(n+(n>1?' Stiegen angelegt':' Stiege angelegt'));return}
 if(b.hasAttribute('data-addst')){tab=addStiegen(1);renderDet();setTimeout(()=>$('stname')?.select(),50);return}
 if(b.id==='strm'){const id=tab,x=cur['x_'+id];ask('Stiege löschen?',`„${x.name||'Stiege'}“ mit allen Abweichungen und Fotos wird gelöscht.`,async()=>{
   await dropPhotos(x);cur['x_'+id]=null;cur.stl=(cur.stl||[]).filter(s=>s!==id);mark('x_'+id);mark('stl');tab='';renderDet()});return}
 if(b.dataset.ovr){const d=b.dataset.ovr,g=cur[d]||{},c={};
  DEF.find(x=>x.k===d)&&fieldsOf(DEF.find(x=>x.k===d)).forEach(f=>{if(g[f.k]!=null)c[f.k]=Array.isArray(g[f.k])?[...g[f.k]]:g[f.k]});
  c.n='';c.p=[];cur['x_'+tab][d]=c;mark('x_'+tab);renderDet();$('sec-'+d)?.scrollIntoView({block:'start'});return}
 if(b.dataset.reset){const d=b.dataset.reset,x=cur['x_'+tab],s=x[d]||{};
  const go=async()=>{for(const p of (s.p||[]))try{await assets?.delete(p.id)}catch(err){};delete x[d];mark('x_'+tab);renderDet()};
  if((s.p||[]).length||(s.n||'').trim())ask('Abweichung entfernen?','Die Angaben, Anmerkungen und Fotos dieser Stiege zu diesem Punkt werden gelöscht.',go,'Entfernen');else go();return}
 if(b.dataset.ph){openLb(b.dataset.ph,+b.dataset.i);return}
 if(b.id==='cp'){try{await navigator.clipboard.writeText(summary(cur));toast('Zusammenfassung kopiert')}catch(err){toast('Kopieren nicht erlaubt')}return}
 if(b.id==='rm'){const o=cur;ask('Anlage löschen?',`„${o.name||'Ohne Adresse'}“ samt allen Angaben, Stiegen und Fotos wird gelöscht.`,async()=>{
  try{clearTimeout(tmr);pend.clear();await db.doc('objekte/'+o.id).delete();
   await dropPhotos(o);for(const s of stiegen(o))await dropPhotos(s.x);
   docs.delete(o.id);location.hash='';toast('Anlage gelöscht')}catch(err){toast('Löschen fehlgeschlagen')}});}
});
V.addEventListener('keydown',e=>{if(e.target.id==='stn'&&e.key==='Enter')V.querySelector('[data-mkst]')?.click()});
$('q').addEventListener('input',renderList);
$('new').onclick=async()=>{
 if(!db){toast('Speichern ist in diesem Browser nicht möglich.');return}
 const id=nid(),o={id,name:'',c:Date.now(),u:Date.now()};
 $('new').disabled=true;
 try{await db.doc('objekte/'+id).set(o);docs.set(id,o);location.hash='a-'+id;setTimeout(()=>$('adr')?.focus(),50)}
 catch(e){toast('Anlegen fehlgeschlagen')}
 $('new').disabled=false;
};

/* ---- Sicherung ---- */
const toDataURL=b=>new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=()=>rej(r.error);r.readAsDataURL(b)});
$('exp').onclick=async()=>{
 if(!db)return;
 const btn=$('exp');btn.disabled=true;st('Sichert…');
 try{
  const objekte=[...docs.values()],fotos={};
  for(const o of objekte)for(const id of photoIds(o)){const b=await assets.get(id);if(b)fotos[id]=await toDataURL(b)}
  const blob=new Blob([JSON.stringify({app:'anlagen-doku',v:1,datum:new Date().toISOString(),objekte,fotos})],{type:'application/json'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='anlagen-doku-'+new Date().toISOString().slice(0,10)+'.json';
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
  toast(objekte.length+' Anlagen gesichert');
 }catch(e){console.log(e);toast('Sicherung fehlgeschlagen')}
 btn.disabled=false;st('Gespeichert');
};
$('imp').addEventListener('change',async e=>{
 const f=e.target.files[0];e.target.value='';if(!f||!db)return;
 let data;try{data=JSON.parse(await f.text())}catch(err){toast('Datei ist keine gültige Sicherung');return}
 if(data?.app!=='anlagen-doku'||!Array.isArray(data.objekte)){toast('Datei ist keine gültige Sicherung');return}
 ask('Sicherung laden?',`${data.objekte.length} Anlagen aus der Sicherung werden übernommen. Anlagen, die es hier schon gibt, werden durch den Stand der Sicherung ersetzt.`,async()=>{
  st('Lade Sicherung…');
  try{
   for(const [id,u] of Object.entries(data.fotos||{}))await assets.put(id,await (await fetch(u)).blob());
   await tx('objekte','readwrite',s=>{data.objekte.forEach(o=>o&&o.id&&s.put(o))});
   await emit();toast(data.objekte.length+' Anlagen geladen');
  }catch(err){console.log(err);toast('Laden fehlgeschlagen')}
  st('Gespeichert');
 },'Laden');
});

/* ---- Routing ---- */
function route(){
 const m=location.hash.match(/^#a-([a-z0-9]+)$/);
 if(pend.size)flush();
 if(m){const o=docs.get(m[1]);if(!cur||cur.id!==m[1])tab='';cur=o?structuredClone(o):null;if(!o&&!loaded){$('det-v').innerHTML='<p style="color:var(--mute)">Lade…</p>'}else renderDet();
  $('list-v').hidden=true;$('det-v').hidden=false;scrollTo(0,0)}
 else{cur=null;tab='';$('det-v').hidden=true;$('list-v').hidden=false;renderList()}
}
addEventListener('hashchange',route);

/* ---- PWA ---- */
if('serviceWorker' in navigator)addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(e=>console.warn('SW',e)));
let instEv=null;
addEventListener('beforeinstallprompt',e=>{e.preventDefault();instEv=e;$('inst').hidden=false});
addEventListener('appinstalled',()=>{instEv=null;$('inst').hidden=true});
$('inst').onclick=async()=>{if(!instEv)return;instEv.prompt();await instEv.userChoice;instEv=null;$('inst').hidden=true};

/* ---- Start ---- */
route();
(async()=>{
 try{if(!window.indexedDB)throw new Error('kein IndexedDB');await idb();db=localDB;assets=localAssets}catch(e){console.log(e);db=null;assets=null}
 if(!db){st('Nur Ansicht');loaded=true;renderList();$('list').insertAdjacentHTML('afterbegin','<p style="color:var(--mute)">Dieser Browser erlaubt kein lokales Speichern (z. B. privater Modus).</p>');return}
 navigator.storage?.persist?.().catch(()=>{});
 db.collection('objekte').onSnapshot(snap=>{
  loaded=true;st(pend.size?'Speichert…':'Gespeichert');
  docs=new Map(snap.docs.map(d=>{const x={...d.data()};x.id=d.id;return[d.id,x]}));
  const m=location.hash.match(/^#a-([a-z0-9]+)$/);
  if(m){
   const o=docs.get(m[1]);
   const typing=V.contains(document.activeElement)&&/INPUT|TEXTAREA/.test(document.activeElement.tagName);
   if(!cur&&o){cur=structuredClone(o);renderDet()}
   else if(cur&&o&&!pend.size&&!saving&&!typing&&!$('lb').open&&!$('cf').open&&o.u!==cur.u){cur=structuredClone(o);renderDet()}
   else if(!o&&!cur)renderDet();
  }else renderList();
 },err=>{console.log(err);st('Speicherfehler');loaded=true;renderList()});
})();
}
