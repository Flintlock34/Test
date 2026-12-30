{
const $=i=>document.getElementById(i);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);

/* ---- Sync-Konfiguration (config.js) ---- */
const CFG=window.SYNC_CONFIG||{};
const S={on:!!(CFG.url&&CFG.anonKey),url:String(CFG.url||'').replace(/\/+$/,''),key:CFG.anonKey,sess:null,member:null,checked:false,boot:false,busy:false,again:false,last:0,err:'',step:'pw',mail:''};

/* ---- lokaler Speicher (IndexedDB): Anlagen, Fotos, Warteschlange ---- */
// Ohne gültige, freigeschaltete Anmeldung bleibt alles gesperrt. Angemeldet geht es auch offline.
const unlocked=()=>!!(S.on&&S.sess&&S.member===true);
let idbP=null;
const idb=()=>idbP||(idbP=new Promise((res,rej)=>{
 const r=indexedDB.open('anlagen-doku',2);
 r.onupgradeneeded=()=>{const d=r.result,has=n=>d.objectStoreNames.contains(n);
  if(!has('objekte'))d.createObjectStore('objekte',{keyPath:'id'});
  if(!has('fotos'))d.createObjectStore('fotos');
  if(!has('outbox'))d.createObjectStore('outbox',{autoIncrement:true});
  if(!has('meta'))d.createObjectStore('meta')};
 r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);
}));
function tx(stores,mode,fn){
 return idb().then(d=>new Promise((res,rej)=>{
  const t=d.transaction(stores,mode),r=fn(t);
  t.oncomplete=()=>{try{res(typeof r==='function'?r():r instanceof IDBRequest?r.result:undefined)}catch(e){rej(e)}};
  t.onerror=t.onabort=()=>rej(t.error||new Error('Speicherfehler'));
 }));
}
const os=(t,n)=>t.objectStore(n);
const getMeta=k=>tx('meta','readonly',t=>os(t,'meta').get(k));
const setMeta=(k,v)=>tx('meta','readwrite',t=>{v==null?os(t,'meta').delete(k):os(t,'meta').put(v,k)});
const queue=(t,op)=>{if(S.on)os(t,'outbox').add(op)};
const listeners=new Set();
async function emit(){
 const all=await tx('objekte','readonly',t=>os(t,'objekte').getAll());
 const snap={docs:(all||[]).map(x=>({id:x.id,data:()=>x}))};
 listeners.forEach(fn=>fn(snap));
}
const changed=()=>{Sync.soon();return emit()};
const localDB={
 doc(path){const id=path.split('/')[1];return{
  set:o=>tx(['objekte','outbox'],'readwrite',t=>{const x={...o,id};os(t,'objekte').put(x);queue(t,{t:'patch',id,patch:x})}).then(changed),
  update:patch=>tx(['objekte','outbox'],'readwrite',t=>{const s=os(t,'objekte'),g=s.get(id);g.onsuccess=()=>{if(g.result)s.put(Object.assign(g.result,patch,{id}))};queue(t,{t:'patch',id,patch})}).then(changed),
  delete:()=>tx(['objekte','outbox'],'readwrite',t=>{os(t,'objekte').delete(id);queue(t,{t:'del',id})}).then(changed)
 }},
 collection(){return{onSnapshot(fn,err){listeners.add(fn);emit().catch(e=>err&&err(e));return()=>listeners.delete(fn)}}}
};
const urls=new Map();
const localAssets={
 async upload(blob){const id=nid();await tx(['fotos','outbox'],'readwrite',t=>{os(t,'fotos').put(blob,id);queue(t,{t:'up',id})});Sync.soon();return{id}},
 put:(id,blob)=>tx('fotos','readwrite',t=>{os(t,'fotos').put(blob,id)}),
 get:id=>tx('fotos','readonly',t=>os(t,'fotos').get(id)),
 async delete(id){
  await tx(['fotos','outbox'],'readwrite',t=>{os(t,'fotos').delete(id);queue(t,{t:'rm',id})});Sync.soon();
  const u=urls.get(id);urls.delete(id);if(u){const x=await u;if(x)URL.revokeObjectURL(x)}
 }
};
function blobUrl(id){
 if(!urls.has(id)){
  const p=(async()=>{let b=await localAssets.get(id);if(!b)b=await fetchFoto(id);return b?URL.createObjectURL(b):''})().catch(()=>'');
  urls.set(id,p);p.then(u=>{if(!u&&urls.get(id)===p)urls.delete(id)});
 }
 return urls.get(id);
}
function hydrate(root){root.querySelectorAll('img[data-blob]').forEach(async i=>{const u=await blobUrl(i.dataset.blob);if(u)i.src=u})}

/* ---- Sync mit Supabase ---- */
class HttpErr extends Error{constructor(s,m){super(m);this.status=s}}
async function api(path,{method='GET',body,headers={},auth=true,raw=false}={}){
 if(auth)await ensureToken();
 const h={apikey:S.key,...headers};
 if(auth)h.Authorization='Bearer '+S.sess.access_token;
 if(body!==undefined&&!(body instanceof Blob)){h['Content-Type']='application/json';body=JSON.stringify(body)}
 const r=await fetch(S.url+path,{method,headers:h,body,cache:'no-store'});
 if(!r.ok){let m='';try{const j=await r.json();m=j.msg||j.message||j.error_description||j.error||''}catch(e){}throw new HttpErr(r.status,m||'Fehler '+r.status)}
 if(raw)return r;
 const t=await r.text();return t?JSON.parse(t):null;
}
async function saveSess(j){
 S.sess=j?{access_token:j.access_token,refresh_token:j.refresh_token,expires_at:j.expires_at||Math.floor(Date.now()/1000)+(j.expires_in||3600),email:j.user?.email||S.sess?.email||S.mail,member:S.member===true}:null;
 await setMeta('sess',S.sess);
}
let refreshing=null;
function ensureToken(){
 if(!S.sess)return Promise.reject(new HttpErr(401,'Nicht angemeldet'));
 if(S.sess.expires_at-60>Date.now()/1000)return Promise.resolve();
 return refreshing||(refreshing=(async()=>{
  try{await saveSess(await api('/auth/v1/token?grant_type=refresh_token',{method:'POST',auth:false,body:{refresh_token:S.sess.refresh_token}}))}
  catch(e){if(e.status>=400&&e.status<500&&e.status!==429){await saveSess(null);S.member=null;renderSync()}throw e}
  finally{refreshing=null}
 })());
}
// Eigene Zugänge ohne echte E-Mail: "max" → max@anlagen.intern
const DOM='anlagen.intern';
const toEmail=u=>{u=u.trim().toLowerCase();if(u.includes('@'))return u;
 return u.replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue').replace(/ß/g,'ss').replace(/\s+/g,'.').replace(/[^a-z0-9._-]/g,'')+'@'+DOM};
const who=m=>String(m||'').endsWith('@'+DOM)?m.slice(0,-DOM.length-1):m;
const sendCode=mail=>api('/auth/v1/otp',{method:'POST',auth:false,body:{email:mail,create_user:true}});
const verifyCode=async(mail,code)=>loginDone(await api('/auth/v1/verify',{method:'POST',auth:false,body:{type:'email',email:mail,token:code}}));
async function loginPw(user,pw){const email=toEmail(user);S.mail=email;
 await loginDone(await api('/auth/v1/token?grant_type=password',{method:'POST',auth:false,body:{email,password:pw}}))}
async function checkMember(){
 const m=!!await api('/rest/v1/rpc/is_member',{method:'POST',body:{}});
 if(!S.sess)return;
 if(m&&!(await getMeta('seeded:'+S.url))){await seed();await setMeta('seeded:'+S.url,true)}
 if(m&&S.member!==true)await loadDraft();
 if(!S.sess)return;
 S.member=m;S.checked=true;S.sess.member=m;await setMeta('sess',S.sess);
}
const goHome=()=>history.replaceState(null,'',location.pathname+location.search);
async function loginDone(j){
 S.member=null;S.checked=false;S.err='';goHome();
 await saveSess(j);await checkMember();
 renderSync();Sync.now();
}
async function logout(){
 if(pend.size)await commit();
 try{await api('/auth/v1/logout',{method:'POST'})}catch(e){}
 await saveSess(null);S.member=null;S.checked=false;S.err='';goHome();renderSync();
}
// Beim ersten Login auf einem Gerät: alles, was schon lokal liegt, hochladen
function seed(){return tx(['objekte','fotos','outbox'],'readwrite',t=>{const ob=os(t,'outbox');
 os(t,'fotos').getAllKeys().onsuccess=e=>e.target.result.forEach(id=>ob.add({t:'up',id}));
 os(t,'objekte').getAll().onsuccess=e=>e.target.result.forEach(o=>ob.add({t:'patch',id:o.id,patch:o}));
})}
async function sendOp(op){
 if(op.t==='patch')await api('/rest/v1/rpc/merge_objekt',{method:'POST',body:{p_id:op.id,p_patch:op.patch}});
 else if(op.t==='del')await api('/rest/v1/rpc/delete_objekt',{method:'POST',body:{p_id:op.id}});
 else if(op.t==='up'){const b=await localAssets.get(op.id);if(b)await api('/storage/v1/object/fotos/'+encodeURIComponent(op.id),{method:'POST',body:b,headers:{'x-upsert':'true','Content-Type':b.type||'image/jpeg'}})}
 else if(op.t==='rm')await api('/storage/v1/object/fotos',{method:'DELETE',body:{prefixes:[op.id]}});
}
async function push(){
 for(;;){
  const batch=await tx('outbox','readonly',t=>{const s=os(t,'outbox'),k=s.getAllKeys(null,20),v=s.getAll(null,20);return()=>k.result.map((key,i)=>({key,op:v.result[i]}))});
  if(!batch.length)return;
  for(const {key,op} of batch){await sendOp(op);await tx('outbox','readwrite',t=>{os(t,'outbox').delete(key)})}
 }
}
// Server-Stand übernehmen, eigene noch nicht übertragene Änderungen bleiben obenauf
function apply(rows){return tx(['objekte','outbox'],'readwrite',t=>{const s=os(t,'objekte');
 os(t,'outbox').getAll().onsuccess=e=>{const ops=e.target.result;
  for(const r of rows){
   const mine=ops.filter(o=>o.id===r.id);
   if(r.deleted){s.delete(r.id);continue}
   if(mine.some(o=>o.t==='del'))continue;
   const x={...(r.data||{}),id:r.id};
   mine.forEach(o=>{if(o.t==='patch')Object.assign(x,o.patch)});
   s.put(x);
  }};
})}
async function pull(){
 const ck='cursor:'+S.url;let c=(await getMeta(ck))||0,neu=false;
 for(;;){
  const rows=await api(`/rest/v1/objekte?select=id,data,deleted,seq&seq=gt.${Math.max(0,c-50)}&order=seq.asc&limit=500`);
  if(rows.length)await apply(rows);
  const mx=rows.reduce((a,r)=>Math.max(a,+r.seq),c);
  if(mx>c)neu=true;c=mx;await setMeta(ck,c);
  if(rows.length<500)break;
 }
 if(neu)await emit();
}
const miss=new Set(),loading=new Map();
function fetchFoto(id){
 if(!S.on||!S.sess||!S.member||!navigator.onLine||miss.has(id))return Promise.resolve(null);
 if(!loading.has(id))loading.set(id,(async()=>{
  try{const b=await (await api('/storage/v1/object/authenticated/fotos/'+encodeURIComponent(id),{raw:true})).blob();await localAssets.put(id,b);return b}
  catch(e){if(e.status===400||e.status===404)miss.add(id);throw e}
  finally{loading.delete(id)}
 })());
 return loading.get(id);
}
// Fotos fürs Offline-Arbeiten vorab laden
async function prefetch(){
 const have=new Set(await tx('fotos','readonly',t=>os(t,'fotos').getAllKeys()));
 for(const o of [...docs.values()])for(const id of photoIds(o))if(!have.has(id)&&!miss.has(id)){try{await fetchFoto(id)}catch(e){}}
}
const Sync={
 t:null,
 soon(){if(!S.on)return;renderSync();clearTimeout(this.t);this.t=setTimeout(()=>this.now(),1500)},
 async now(){
  if(!S.on||!S.sess||S.member===false)return;
  if(S.busy){S.again=true;return}
  if(!navigator.onLine){renderSync();return}
  S.busy=true;renderSync();
  try{
   if(!S.checked)await checkMember();
   if(S.member){await push();await pull();S.last=Date.now();S.err='';prefetch();await window.WART?.sync()}
  }catch(e){console.log('sync',e);if(e.status===403)await checkMember().catch(()=>{});S.err=e.status===401?'Anmeldung abgelaufen':e.status===403?'Kein Zugriff':e instanceof HttpErr?e.message:'Server nicht erreichbar'}
  S.busy=false;renderSync();
  if(S.again){S.again=false;this.now()}
 }
};
/* ---- Anmeldefenster ---- */
let lgKey=null,wasOpen=null;
const btnOut='<button class="lnk" data-sy="out">Abmelden</button>';
function renderLogin(){
 let k,h;
 if(!S.on){k='off';h='<p>Die Anmeldung ist nicht eingerichtet (config.js).</p>'}
 else if(!S.boot){k='boot';h='<p>Lade…</p>'}
 else if(!db){k='nodb';h='<p>Dieser Browser erlaubt kein lokales Speichern (z. B. privater Modus). Eine Anmeldung ist so nicht möglich.</p>'}
 else if(!S.sess){k=S.step;
  h=S.step==='code'
   ?`<p>Code an <b>${esc(S.mail)}</b> geschickt. Bitte aus der E-Mail eingeben:</p><label class="f">Code<input id="sycode" inputmode="numeric" autocomplete="one-time-code" maxlength="10"></label><button class="btn" data-sy="verify">Anmelden</button><button class="lnk" data-sy="tomail">Andere E-Mail</button>`
   :S.step==='mail'
   ?`<label class="f">E-Mail<input id="symail" type="email" autocomplete="email" placeholder="name@firma.at" value="${esc(S.mail.endsWith('@'+DOM)?'':S.mail)}"></label><button class="btn" data-sy="send">Code schicken</button><button class="lnk" data-sy="topw">Zurück zur Anmeldung mit Passwort</button>`
   :`<label class="f">Benutzername<input id="syuser" autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(who(S.mail))}"></label><label class="f">Passwort<input id="sypw" type="password" autocomplete="current-password"></label><button class="btn" data-sy="pw">Anmelden</button><button class="lnk" data-sy="tomail">Stattdessen mit E-Mail-Code anmelden</button>`;
 }else if(S.member===false){k='no';h=`<p><b>${esc(who(S.sess.email))}</b> ist nicht freigeschaltet. Bitte beim Admin melden.</p>${btnOut}`}
 else{
  const m=!navigator.onLine?'Offline – der Zugang kann erst mit Internetverbindung geprüft werden.':S.err;
  k='check:'+m;h=m?`<p>${esc(m)}</p><button class="btn" data-sy="now">Erneut versuchen</button>${btnOut}`:'<p>Zugang wird geprüft…</p>';
 }
 // Nur bei Zustandswechsel neu zeichnen, sonst gingen Eingaben verloren
 if(k!==lgKey){lgKey=k;$('lerr').textContent='';$('lg').innerHTML=h}
}
async function renderSync(){
 const open=unlocked();
 if(open){lgKey=null;$('lg').innerHTML=''}else renderLogin();
 if(open!==wasOpen){wasOpen=open;$('hr').hidden=!open;route()}
 const box=$('sync'),sy=$('sy');
 if(!open){box.innerHTML='';sy.textContent='';return}
 const n=await tx('outbox','readonly',t=>os(t,'outbox').count()).catch(()=>0);
 if(!unlocked())return;
 const off=!navigator.onLine;
 const head=off?'Offline':S.busy?'Gleicht ab…':S.err?'Sync-Fehler':n?n+' ausstehend':'Synchronisiert';
 const html=`<p><b>Geräte-Sync</b> · angemeldet als ${esc(who(S.sess.email))}<br>${off?'Offline – Änderungen werden übertragen, sobald wieder Netz da ist.':S.err?'Fehler: '+esc(S.err):S.last?'Zuletzt abgeglichen um '+new Date(S.last).toLocaleTimeString('de-AT',{hour:'2-digit',minute:'2-digit'}):'Noch nicht abgeglichen'}${n?` · ${n} Änderung${n>1?'en':''} warten`:''}</p><div class="row"><button class="btn alt" data-sy="now"${S.busy||off?' disabled':''}>Jetzt abgleichen</button><button class="lnk" data-sy="out">Abmelden</button></div>`;
 sy.textContent=head;
 box.innerHTML=html;
}

/* ---- Inhalte ---- */
const ORTE=['Vorraum','Küche','Bad / WC','Abstellraum','Steigschacht','Gang / Stiegenhaus','Keller','Unbekannt'];
const DEF=[
 {k:'s1',t:'Heizungsanlage',hint:'Zentrale Wärmeerzeugung der Anlage.',f:[
  {k:'v',m:1,o:['Gas','Öl','Fernwärme','Wärmepumpe','Pellets / Biomasse','Gasetagenheizung je Wohnung','Elektro','Sonstige']},
  {k:'ort',tx:'Standort Heizraum / Übergabestation'}]},
 {k:'s2',t:'Warmwasser',hint:'Mehrfachauswahl, wenn es gemischt ist.',f:[
  {k:'v',m:1,o:['Zentral','Elektrospeicher (Boiler)','E-Durchlauferhitzer','Gastherme / Gas-DLE','Wohnungsstation','Wärmepumpenboiler']}]},
 {k:'s3',t:'Heizkörperventile',f:[
  {k:'v',m:1,o:['Danfoss','Herz','Heimeier','Oventrop','TA','Comap','Sonstige']},
  {k:'typ',tx:'Modell / Gewinde / Kopf (z. B. RA-N, M30 × 1,5)'}]},
 {k:'s4',t:'Wohnungsabsperrungen',sub:[
  {h:'Wasser',c:'ws',f:[{k:'wso',l:'Wo',m:1,o:ORTE},{k:'wst',l:'Typ',m:1,o:['Kugelhahn','Schrägsitzventil','Geradsitzventil','Beim Wasserzähler','Sonstige']},{k:'nws',l:'Anmerkung',ta:1}]},
  {h:'Heizung',c:'hz',f:[{k:'hzo',l:'Wo',m:1,o:ORTE},{k:'hzt',l:'Typ',m:1,o:['Kugelhahn','Schrägsitzventil','Strangregulierventil','Sonstige']},{k:'nhz',l:'Anmerkung',ta:1}]}]},
 {k:'s5',t:'Schlüssel',hint:'Tresor-Codes bitte nicht hier eintragen.',f:[
  {k:'v',o:['Schlüsseltresor vor Ort','Schlüssel in der Firma','Bei Hausverwaltung / Hausbetreuung','Kein Zugang hinterlegt']},
  {k:'ort',tx:'Standort Tresor / Schlüsselnummer in der Firma'}]}
];
const fieldsOf=d=>d.sub?d.sub.flatMap(s=>s.f):d.f;
const flabel=(d,f)=>{const u=d.sub&&d.sub.find(u=>u.f.includes(f));return (u?u.h+' ':'')+(f.tx||f.l||'')};
let db=null,assets=null,docs=new Map(),cur=null,tab='',pend=new Set(),tmr=null,fresh=new Set(),gone=new Set(),neu=new Set(),draft=null,dOwner='',dT=null,showAll=false,saving=false,loaded=false,lbIdx=0,lbSec=null,lbObj=null,lbKey=null;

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
const shared=()=>S.on&&S.sess&&S.member;

/* ---- Liste ---- */
function renderList(){
 const q=$('q').value.trim().toLowerCase();
 const all=[...docs.values()].sort((a,b)=>(a.name||'~').localeCompare(b.name||'~','de',{numeric:true,sensitivity:'base'}));
 const rows=all.filter(o=>!q||[o.name,o.plz,o.hv,o.kontakt].join(' ').toLowerCase().includes(q));
 if(!loaded){$('list').innerHTML='<p style="color:var(--mute)">Lade Anlagen…</p>';return}
 if(!all.length){$('list').innerHTML=`<div class="empty"><h2>Noch keine Anlage erfasst</h2><p>Leg die erste Wohnanlage an und tipp dich durch die fünf Punkte: Heizungsanlage, Warmwasser, Heizkörperventile, Absperrungen in den Wohnungen und Schlüssel. Bei mehreren Stiegen erfasst du pro Stiege nur, was anders ist. Fotos gehen direkt mit der Handykamera.</p>${db?'<button class="btn" onclick="document.getElementById(\'new\').click()">Erste Anlage anlegen</button>':''}</div>`;return}
 if(!rows.length){$('list').innerHTML='<p style="color:var(--mute)">Keine Anlage passt zur Suche.</p>';return}
 const cap=!q&&rows.length>5,vis=cap&&!showAll?rows.slice(0,5):rows;
 $('list').innerHTML=vis.map(o=>{
  const n=photoCount(o),ns=stiegen(o).length;
  return `<a class="it" href="#a-${esc(o.id)}"><h3>${esc(o.name||'Ohne Adresse')}</h3>
  <div class="m">${esc([o.plz&&'PLZ '+o.plz,o.hv,ns?ns+(ns>1?' Stiegen':' Stiege'):'',n?n+' Fotos':'',o.u?'zuletzt '+fmt(o.u):''].filter(Boolean).join(' · '))}</div></a>`}).join('')
  +(cap?`<button class="more" id="more" aria-expanded="${showAll}">${showAll?'Weniger anzeigen':'Alle '+rows.length+' Anlagen anzeigen'}<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" style="transform:rotate(${showAll?180:0}deg)"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`:'');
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
 if(f.ta)return `<label class="f fl">${esc(f.l)}${tab?' zu dieser Stiege':''}<textarea data-s="${sk}" data-f="${f.k}">${esc(s[f.k]||'')}</textarea></label>`;
 return chips(f,s,sk);
}
function photos(s,sk){
 const p=s.p||[];
 return `<div class="ph" id="ph-${sk}">${p.map((x,i)=>`<button class="t" data-ph="${sk}" data-i="${i}" aria-label="Foto ${i+1} öffnen"><img data-blob="${esc(x.id)}" alt="${esc(x.c||'Foto')}">${x.c?`<span>${esc(x.c)}</span>`:''}</button>`).join('')}
 ${assets?`<label class="add"><input type="file" accept="image/*" multiple data-up="${sk}"><b>+</b>Foto</label>`:''}</div>`;
}
function form(d,s){
 return `${d.sub?`<div class="sub">${d.sub.map(u=>`<div><h3 class="${u.c}">${u.h}</h3>${u.f.map(f=>field(f,s,d.k)).join('')}</div>`).join('')}</div>`:d.f.map(f=>field(f,s,d.k)).join('')}
  ${d.sub&&!(s.n||'').trim()?'':`<label class="f fl">${d.sub?'Gemeinsame Anmerkung (frühere Einträge)':'Anmerkungen'+(tab?' zu dieser Stiege':'')}<textarea data-s="${d.k}" data-f="n">${esc(s.n||'')}</textarea></label>`}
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
// Änderungen werden erst gespeichert, wenn man beim Verlassen der Anlage bestätigt.
// Bis dahin liegt ein Entwurf nur auf diesem Gerät (übersteht auch Sperren oder Schließen der App).
function mark(k){pend.add(k);cur.u=Date.now();st('Nicht gespeichert');saveDraft()}
// Jeder Benutzer hat seinen eigenen Entwurf (dOwner), er wird nur ihm wieder geöffnet.
const draftKey=()=>'draft:'+dOwner;
function saveDraft(now){
 clearTimeout(dT);
 const w=()=>{if(cur&&pend.size)setMeta(draftKey(),{id:cur.id,data:structuredClone(cur),keys:[...pend],fresh:[...fresh],gone:[...gone],neu:neu.has(cur.id)}).catch(()=>{})};
 now?w():dT=setTimeout(w,300);
}
async function clearDraft(){clearTimeout(dT);draft=null;await setMeta(draftKey(),null).catch(()=>{})}
// Vor dem Entsperren: Entwurf des angemeldeten Benutzers holen und dessen Anlage ansteuern
async function loadDraft(){
 dOwner=S.sess.email||'';draft=null;
 try{
  let d=await getMeta(draftKey());
  if(!d&&(d=await getMeta('draft'))){await setMeta(draftKey(),d);await setMeta('draft',null)} // Entwurf aus der Vorversion
  draft=d||null;
 }catch(e){console.log('draft',e)}
 if(draft?.id&&location.hash!=='#a-'+draft.id)history.replaceState(null,'','#a-'+draft.id);
}
async function flush(){
 if(!db||!cur||!pend.size)return true;
 saving=true;const id=cur.id,patch={u:cur.u};pend.forEach(k=>patch[k]=cur[k]===undefined?'':cur[k]);pend.clear();
 let ok=true;
 try{await db.doc('objekte/'+id).update(structuredClone(patch));st('Gespeichert')}
 catch(e){ok=false;console.log('save',e);st('Nicht gespeichert');toast('Speichern fehlgeschlagen – Speicherplatz am Gerät prüfen.');Object.keys(patch).forEach(k=>k!=='u'&&pend.add(k))}
 saving=false;return ok;
}
async function commit(){
 const id0=cur?.id;
 if(!await flush())return false;
 for(const id of gone)try{await assets?.delete(id)}catch(e){}
 gone.clear();fresh.clear();neu.delete(id0);await clearDraft();
 toast(navigator.onLine?'✓ Änderungen gespeichert':'✓ Gespeichert – wird übertragen, sobald wieder Netz da ist');
 return true;
}
async function discard(){
 const o=cur;
 for(const id of fresh)try{await assets?.delete(id)}catch(e){}
 fresh.clear();gone.clear();pend.clear();await clearDraft();
 if(o&&neu.has(o.id)){neu.delete(o.id);try{await db.doc('objekte/'+o.id).delete();docs.delete(o.id)}catch(e){}}
 cur=null;st('Gespeichert');toast('Änderungen verworfen');
}
let svWant=null;
function askSave(want){
 svWant=want;const d=$('sv');
 if(!d){commit().then(ok=>{if(ok)location.hash=want});return}
 d.showModal();
}
if($('sv')){
 $('svs').onclick=async()=>{$('sv').close();if(await commit())location.hash=svWant};
 $('svd').onclick=async()=>{$('sv').close();await discard();location.hash=svWant};
 $('svk').onclick=()=>$('sv').close();
}
addEventListener('visibilitychange',()=>{
 if(document.visibilityState==='hidden'&&pend.size)saveDraft(true);
 if(document.visibilityState==='visible')Sync.now();
});
addEventListener('beforeunload',e=>{if(pend.size){saveDraft(true);e.preventDefault();e.returnValue=''}});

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
const deferPhotos=o=>{for(const d of DEF)for(const p of (o?.[d.k]?.p||[]))gone.add(p.id)};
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
   const r=await assets.upload(b);fresh.add(r.id);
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
 const p=lbObj[lbSec].p,[x]=p.splice(lbIdx,1);mark(lbKey);gone.add(x.id);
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
 if(b.hasAttribute('data-back')){location.hash='anlagen';return}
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
   deferPhotos(x);cur['x_'+id]=null;cur.stl=(cur.stl||[]).filter(s=>s!==id);mark('x_'+id);mark('stl');tab='';renderDet()});return}
 if(b.dataset.ovr){const d=b.dataset.ovr,g=cur[d]||{},c={};
  DEF.find(x=>x.k===d)&&fieldsOf(DEF.find(x=>x.k===d)).forEach(f=>{if(!f.ta&&g[f.k]!=null)c[f.k]=Array.isArray(g[f.k])?[...g[f.k]]:g[f.k]});
  c.n='';c.p=[];cur['x_'+tab][d]=c;mark('x_'+tab);renderDet();$('sec-'+d)?.scrollIntoView({block:'start'});return}
 if(b.dataset.reset){const d=b.dataset.reset,x=cur['x_'+tab],s=x[d]||{};
  const go=async()=>{deferPhotos({[d]:s});delete x[d];mark('x_'+tab);renderDet()};
  if((s.p||[]).length||(s.n||'').trim())ask('Abweichung entfernen?','Die Angaben, Anmerkungen und Fotos dieser Stiege zu diesem Punkt werden gelöscht.',go,'Entfernen');else go();return}
 if(b.dataset.ph){openLb(b.dataset.ph,+b.dataset.i);return}
 if(b.id==='cp'){try{await navigator.clipboard.writeText(summary(cur));toast('Zusammenfassung kopiert')}catch(err){toast('Kopieren nicht erlaubt')}return}
 if(b.id==='rm'){const o=cur;ask('Anlage löschen?',`„${o.name||'Ohne Adresse'}“ samt allen Angaben, Stiegen und Fotos wird ${shared()?'auf allen Geräten ':''}gelöscht.`,async()=>{
  try{clearTimeout(tmr);pend.clear();fresh.forEach(id=>gone.add(id));for(const id of gone)try{await assets?.delete(id)}catch(err){};fresh.clear();gone.clear();neu.delete(o.id);await clearDraft();await db.doc('objekte/'+o.id).delete();
   await dropPhotos(o);for(const s of stiegen(o))await dropPhotos(s.x);
   docs.delete(o.id);location.hash='anlagen';toast('Anlage gelöscht')}catch(err){toast('Löschen fehlgeschlagen')}});}
});
V.addEventListener('keydown',e=>{if(e.target.id==='stn'&&e.key==='Enter')V.querySelector('[data-mkst]')?.click()});
$('q').addEventListener('input',renderList);
$('list').addEventListener('click',e=>{if(e.target.closest('#more')){showAll=!showAll;renderList()}});
$('new').onclick=async()=>{
 if(!unlocked())return;
 if(!db){toast('Speichern ist in diesem Browser nicht möglich.');return}
 const id=nid(),o={id,name:'',c:Date.now(),u:Date.now()};
 $('new').disabled=true;
 try{await db.doc('objekte/'+id).set(o);docs.set(id,o);neu.add(id);location.hash='a-'+id;setTimeout(()=>$('adr')?.focus(),50)}
 catch(e){toast('Anlegen fehlgeschlagen')}
 $('new').disabled=false;
};

/* ---- Sync-Bedienung ---- */
const say=t=>{if(unlocked())toast(t);else $('lerr').textContent=t};
async function onSync(e){
 const b=e.target.closest('[data-sy]');if(!b)return;const a=b.dataset.sy;$('lerr').textContent='';
 try{
  if(a==='send'){const m=$('symail').value.trim();if(!/^\S+@\S+\.\S+$/.test(m)){say('Bitte eine gültige E-Mail eingeben');return}
   b.disabled=true;S.mail=m;await sendCode(m);S.step='code';b.blur();await renderSync();$('sycode')?.focus();toast('Code wurde geschickt')}
  else if(a==='verify'){const c=$('sycode').value.replace(/\s/g,'');if(!c){$('sycode').focus();return}
   b.disabled=true;$('sycode').blur();await verifyCode(S.mail,c);S.step='pw';if(S.member)toast('Angemeldet – Daten werden abgeglichen')}
  else if(a==='pw'){const u=$('syuser').value.trim(),p=$('sypw').value;
   if(!u){$('syuser').focus();return}if(!p){$('sypw').focus();return}
   b.disabled=true;$('sypw').blur();await loginPw(u,p);if(S.member)toast('Angemeldet – Daten werden abgeglichen')}
  else if(a==='tomail'){S.step='mail';renderSync();$('symail')?.focus()}
  else if(a==='topw'){S.step='pw';renderSync();$('syuser')?.focus()}
  else if(a==='now')Sync.now();
  else if(a==='out')ask('Abmelden?','Die Anlagen sind danach gesperrt und erst nach erneuter Anmeldung wieder sichtbar.',logout,'Abmelden');
 }catch(err){console.log(err);b.disabled=false;
  renderSync();say(err.status===429?'Zu viele Versuche – bitte kurz warten':a==='verify'?'Code falsch oder abgelaufen':a==='pw'&&err.status===400?'Benutzername oder Passwort falsch':err instanceof HttpErr?err.message:'Server nicht erreichbar')}
}
$('sync').addEventListener('click',onSync);
$('login-v').addEventListener('click',onSync);
$('login-v').addEventListener('keydown',e=>{if(e.key!=='Enter')return;
 if(e.target.id==='syuser')$('sypw')?.focus();
 if(e.target.id==='sypw')$('lg').querySelector('[data-sy=pw]')?.click();
 if(e.target.id==='symail')$('lg').querySelector('[data-sy=send]')?.click();
 if(e.target.id==='sycode')$('lg').querySelector('[data-sy=verify]')?.click()});
addEventListener('online',()=>Sync.now());
addEventListener('offline',()=>renderSync());
setInterval(()=>{if(document.visibilityState==='visible')Sync.now()},30000);

/* ---- Sicherung ---- */
const toDataURL=b=>new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=()=>rej(r.error);r.readAsDataURL(b)});
$('exp').onclick=async()=>{
 if(!db||!unlocked())return;
 const btn=$('exp');btn.disabled=true;st('Sichert…');
 try{
  const objekte=[...docs.values()],fotos={};
  for(const o of objekte)for(const id of photoIds(o)){const b=await assets.get(id)||await fetchFoto(id).catch(()=>null);if(b)fotos[id]=await toDataURL(b)}
  const blob=new Blob([JSON.stringify({app:'anlagen-doku',v:1,datum:new Date().toISOString(),objekte,fotos})],{type:'application/json'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='anlagen-doku-'+new Date().toISOString().slice(0,10)+'.json';
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
  toast(objekte.length+' Anlagen gesichert');
 }catch(e){console.log(e);toast('Sicherung fehlgeschlagen')}
 btn.disabled=false;st('Gespeichert');
};
$('imp').addEventListener('change',async e=>{
 const f=e.target.files[0];e.target.value='';if(!f||!db||!unlocked())return;
 let data;try{data=JSON.parse(await f.text())}catch(err){toast('Datei ist keine gültige Sicherung');return}
 if(data?.app!=='anlagen-doku'||!Array.isArray(data.objekte)){toast('Datei ist keine gültige Sicherung');return}
 ask('Sicherung laden?',`${data.objekte.length} Anlagen aus der Sicherung werden übernommen${shared()?' und mit allen Geräten geteilt':''}. Anlagen, die es hier schon gibt, werden durch den Stand der Sicherung ersetzt.`,async()=>{
  st('Lade Sicherung…');
  try{
   const fotos=[];for(const [id,u] of Object.entries(data.fotos||{}))fotos.push([id,await (await fetch(u)).blob()]);
   await tx(['objekte','fotos','outbox'],'readwrite',t=>{
    fotos.forEach(([id,b])=>{os(t,'fotos').put(b,id);queue(t,{t:'up',id})});
    data.objekte.forEach(o=>{if(o&&o.id){os(t,'objekte').put(o);queue(t,{t:'patch',id:o.id,patch:o})}});
   });
   await changed();toast(data.objekte.length+' Anlagen geladen');
  }catch(err){console.log(err);toast('Laden fehlgeschlagen')}
  st('Gespeichert');
 },'Laden');
});

/* ---- Routing ---- */
function route(){
 const m=location.hash.match(/^#a-([a-z0-9]+)$/);
 if(cur&&unlocked()&&(!m||m[1]!==cur.id)){
  // Anlage wird verlassen: bei Änderungen erst fragen
  if(pend.size){const want=location.hash||'#';history.replaceState(null,'','#a-'+cur.id);askSave(want);return}
  if(neu.has(cur.id)){const id=cur.id;neu.delete(id);docs.delete(id);db?.doc('objekte/'+id).delete().catch(()=>{})}
 }
 const show=id=>['login-v','home-v','list-v','det-v','wart-v'].forEach(v=>{$(v).hidden=v!==id});
 if(!unlocked()){
  // Gesperrt: Entwurf sofort sichern, dann auch bereits gezeichnete Daten aus der Seite entfernen
  if(cur&&pend.size){saveDraft(true);pend.clear();fresh.clear();gone.clear();neu.delete(cur.id)}
  cur=null;tab='';$('lb').close();$('cf').close();$('sv')?.close();$('q').value='';$('list').innerHTML='';$('det-v').innerHTML='';$('lbi').removeAttribute('src');$('lbc').value='';
  window.WART?.sperren();show('login-v');return}
 if(m){const o=docs.get(m[1]);if(!cur||cur.id!==m[1])tab='';
  if(draft&&draft.id===m[1]){cur=draft.data;pend=new Set(draft.keys);fresh=new Set(draft.fresh);gone=new Set(draft.gone);if(draft.neu)neu.add(draft.id);draft=null;st('Nicht gespeichert');setTimeout(()=>toast('Nicht gespeicherte Änderungen wiederhergestellt'),300);renderDet();show('det-v');scrollTo(0,0);return}
  if(!cur||cur.id!==m[1]||!pend.size)cur=o?structuredClone(o):null;if(!o&&!loaded){$('det-v').innerHTML='<p style="color:var(--mute)">Lade…</p>'}else renderDet();
  show('det-v');scrollTo(0,0)}
 else{cur=null;tab='';if(/^#w(artungen$|q$|[fved]?-[a-z0-9]+$)/.test(location.hash)&&window.WART){show('wart-v');WART.route()}
  else if(location.hash==='#anlagen'){show('list-v');renderList()}else{show('home-v');window.WART?.laden()}}
}
addEventListener('hashchange',route);

/* ---- PWA ---- */
if('serviceWorker' in navigator)addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(e=>console.warn('SW',e)));
let instEv=null;
addEventListener('beforeinstallprompt',e=>{e.preventDefault();instEv=e;$('inst').hidden=false});
addEventListener('appinstalled',()=>{instEv=null;$('inst').hidden=true});
$('inst').onclick=async()=>{if(!instEv)return;instEv.prompt();await instEv.userChoice;instEv=null;$('inst').hidden=true};

/* ---- Schnittstelle für wartungen.js ---- */
window.APP={S,api,esc,nid,who,toast,ask,unlocked,docs:()=>docs,sync:()=>Sync.now(),
 neueAnlage:async a=>{const id=nid(),o={...a,id,c:Date.now(),u:Date.now()};await db.doc('objekte/'+id).set(o);docs.set(id,o);return o}};
const wartungen=new Promise(ok=>{const s=document.createElement('script');s.src='wartungen.js?v='+(window.APP_VERSION||'');s.onload=ok;s.onerror=()=>{console.warn('wartungen.js fehlt');ok()};document.head.append(s)});

/* ---- Start ---- */
renderSync();
(async()=>{
 await wartungen;
 try{if(!window.indexedDB)throw new Error('kein IndexedDB');await idb();db=localDB;assets=localAssets}catch(e){console.log(e);db=null;assets=null}
 if(!db){S.boot=true;renderSync();return}
 navigator.storage?.persist?.().catch(()=>{});
 db.collection('objekte').onSnapshot(snap=>{
  loaded=true;st(pend.size?'Speichert…':'Gespeichert');
  docs=new Map(snap.docs.map(d=>{const x={...d.data()};x.id=d.id;return[d.id,x]}));
  if(!unlocked())return;
  const m=location.hash.match(/^#a-([a-z0-9]+)$/);
  if(m){
   const o=docs.get(m[1]);
   const typing=V.contains(document.activeElement)&&/INPUT|TEXTAREA/.test(document.activeElement.tagName);
   if(!cur&&o){cur=structuredClone(o);renderDet()}
   else if(cur&&o&&!pend.size&&!saving&&!typing&&!$('lb').open&&!$('cf').open&&o.u!==cur.u){cur=structuredClone(o);renderDet()}
   else if(!o&&!cur)renderDet();
  }else renderList();
 },err=>{console.log(err);st('Speicherfehler');loaded=true;if(unlocked())renderList()});
 if(S.on){S.sess=(await getMeta('sess').catch(()=>null))||null;S.member=S.sess?.member===true?true:null}
 if(unlocked())await loadDraft();
 S.boot=true;renderSync();Sync.now();
})();
}
