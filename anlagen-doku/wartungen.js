/* Wartungen: Protokoll je Anlage, Ausfüllen am Handy (auch offline), PDF an die Firma,
   Änderungen am Protokoll nur mit Bestätigung der Administration.
   Nutzt Anmeldung und Netzwerk aus app.js (window.APP). Eigene lokale Datenbank "anlagen-wartung". */
{
const {S,api,esc,nid,who,toast,ask,unlocked}=window.APP;
const objekte=()=>window.APP.docs(),$=i=>document.getElementById(i),R=$('wart-v');
const LEG={O:'in Ordnung',P:'geprüft',R:'gereinigt',E:'eingestellt',W:'gewartet',T:'getauscht',M:'mangelhaft',J:'Ja',N:'Nein'},BST=[...'OPERWTMJN'];
const ART={W:'Wartung',K:'Kontrolle',I:'Inspektion'};
const pad=n=>String(n).padStart(2,'0');
const heute=()=>{const d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())};
const de=s=>s?s.split('-').reverse().join('.'):'ohne Datum';
const zeit=t=>t?new Date(t).toLocaleDateString('de-AT',{day:'numeric',month:'numeric',year:'numeric'}):'';
const mail=()=>S.sess?.email||'';
const klon=o=>structuredClone(o);

/* ---- lokaler Speicher ---- */
const LAGER=['vorlagen','vorschlaege','wartungen','entwuerfe'];
let dbP=null;
const idb=()=>dbP||(dbP=new Promise((ok,no)=>{const r=indexedDB.open('anlagen-wartung',1);
 r.onupgradeneeded=()=>{LAGER.forEach(n=>r.result.createObjectStore(n,{keyPath:'id'}));r.result.createObjectStore('outbox',{autoIncrement:true});r.result.createObjectStore('kv')};
 r.onsuccess=()=>ok(r.result);r.onerror=()=>{dbP=null;no(r.error)}}));
const tx=(st,mode,fn)=>idb().then(d=>new Promise((ok,no)=>{const t=d.transaction(st,mode),r=fn(n=>t.objectStore(n));
 t.oncomplete=()=>ok(r instanceof IDBRequest?r.result:undefined);t.onerror=t.onabort=()=>no(t.error||Error('Speicherfehler'))}));
const kv=k=>tx(['kv'],'readonly',s=>s('kv').get(k));
const setKv=(k,v)=>tx(['kv'],'readwrite',s=>{v==null?s('kv').delete(k):s('kv').put(v,k)});

const M={vorlagen:new Map(),vorschlaege:new Map(),wartungen:new Map(),entwuerfe:new Map(),ops:[]};
let admin=false,fehlt=false,fehler='',geladen='',laeuft=null;
async function laden(){
 for(const n of LAGER)M[n]=new Map((await tx([n],'readonly',s=>s(n).getAll())).map(x=>[x.id,x]));
 const k=await tx(['outbox'],'readonly',s=>s('outbox').getAllKeys()),v=await tx(['outbox'],'readonly',s=>s('outbox').getAll());
 M.ops=v.map((o,i)=>({...o,key:k[i]})).filter(o=>o.owner===mail());
 admin=!!await kv('admin:'+mail());geladen=mail();
 zaehler();
}
const zaehler=()=>{const n=admin?offene().length:0,e=$('wcnt');e.hidden=!n;e.textContent=n+(n>1?' Änderungen':' Änderung')+' zu bestätigen'};
const offene=oid=>[...M.vorschlaege.values()].filter(p=>p.status==='offen'&&!M.vorlagen.get(p.objekt_id)?.data.geloescht&&(!oid||p.objekt_id===oid)).sort((a,b)=>a.erstellt<b.erstellt?-1:1);
const fertige=oid=>[...M.wartungen.values()].filter(w=>w.objekt_id===oid).sort((a,b)=>(b.data.datum||'').localeCompare(a.data.datum||'')||(a.erstellt<b.erstellt?1:-1));
const entwurf=oid=>[...M.entwuerfe.values()].find(e=>e.oid===oid&&e.owner===mail());

/* ---- Abgleich mit dem Server (wird von app.js nach dem normalen Abgleich aufgerufen) ---- */
const rpc=(f,b)=>api('/rest/v1/rpc/'+f,{method:'POST',body:b});
async function senden(o){
 if(o.t==='fertig')await rpc('wartung_abschliessen',{p_id:o.id,p_objekt:o.oid,p_data:o.data});
 else if(o.t==='vorschlag')await rpc('wartung_vorschlagen',{p_id:o.id,p_objekt:o.oid,p_basis:o.basis,p_data:o.data,p_kommentar:o.kommentar});
 else if(o.t==='mail'){
  const w=M.wartungen.get(o.id);if(!w)return;
  const d=w.data,pdf=(await pdfBauen(w)).output('datauristring').split('base64,')[1];
  await api('/functions/v1/wartung',{method:'POST',body:{schluessel:o.k,pdf,datei:dateiname(w),betreff:`Wartungsprotokoll ${d.anlage.name}, ${de(d.datum)}`+(d.korrektur?' (Korrektur)':''),anlage:d.anlage.name,datum:de(d.datum),monteur:d.monteur}});
  await rpc('wartung_gemailt',{p_id:o.id});
 }
}
async function abgleich(){
 let neu=false;
 try{
  if(geladen!==mail())await laden();
  const a=!!await rpc('ist_admin',{});if(a!==admin){admin=a;neu=true}
  await setKv('admin:'+mail(),a);fehlt=false;fehler='';
  // Daten vor E-Mails. Ein Fehler bei einem Eintrag hält die anderen nicht auf.
  for(const o of [...M.ops].sort((a,b)=>(a.t==='mail')-(b.t==='mail')||a.key-b.key)){
   try{await senden(o);await tx(['outbox'],'readwrite',s=>{s('outbox').delete(o.key)});neu=true}
   catch(e){if(!e.status||e.status===401)throw e;console.log('wartung',o.t,e);
    const t=o.t==='mail'&&e.status===404?'Der E-Mail-Versand ist noch nicht eingerichtet':e.message;
    if(o.err!==t){const {key,...x}=o;x.err=t;await tx(['outbox'],'readwrite',s=>{s('outbox').put(x,key)});neu=true}}
  }
  for(const n of ['vorlagen','vorschlaege','wartungen']){
   const tab=n==='wartungen'?n:'wartung_'+n,ck='cursor:'+S.url+':'+n;let c=(await kv(ck))||0;
   for(;;){
    const z=await api(`/rest/v1/${tab}?select=*&seq=gt.${Math.max(0,c-50)}&order=seq.asc&limit=200`);
    const mx=z.reduce((m,r)=>Math.max(m,+r.seq),c);
    if(z.some(r=>M[n].get(r.id)?.seq!==r.seq))neu=true;
    await tx([n,'kv'],'readwrite',s=>{z.forEach(r=>r.deleted?s(n).delete(r.id):s(n).put(r));s('kv').put(mx,ck)});
    if(z.length<200||mx===c)break;c=mx;
   }
  }
 }catch(e){console.log('wartungen',e);if(e.status===404)fehlt=true;fehler=e.status===404?'Die Wartungen sind am Server noch nicht eingerichtet (supabase/wartungen.sql ausführen).':e.status?e.message:'Server nicht erreichbar'}
 await laden();
 if(admin&&!fehler&&await loesen())await laden();
 if(neu||fehler)neuZeichnen();
}
// Einträge aus der ersten Version hingen an der Anlagen-Doku. Namen einmalig ins Protokoll schreiben, danach sind beide getrennt.
async function loesen(){
 let n=0;for(const v of M.vorlagen.values()){const a=anl(v.id);if(v.data.anlage||!a.name)continue;
  try{await vorlageSpeichern(v.id,{...v.data,anlage:a},v.version);n++}catch(e){console.log('loesen',e)}}
 return n;
}
const sync=()=>laeuft||(laeuft=abgleich().finally(()=>laeuft=null));
const einreihen=(s,o)=>s('outbox').add({...o,owner:mail()});

/* ---- Protokoll: Zusammenführen und Vergleichen ---- */
const gleich=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const istListe=x=>Array.isArray(x)&&(!x.length||!!x[0]?.id);
// Dreiwege-Zusammenführung: nur was im Vorschlag wirklich geändert wurde, kommt in den aktuellen Stand
function misch(basis,mein,akt){
 if(gleich(basis,mein))return akt;if(gleich(basis,akt)||akt===undefined)return mein;
 if(Array.isArray(mein)&&istListe(mein)&&istListe(akt)&&istListe(basis)){
  const m=l=>new Map(l.map(x=>[x.id,x])),b=m(basis),c=m(akt),mm=m(mein);
  const folge=(l,o)=>l.filter(x=>o.has(x.id)&&b.has(x.id)).map(x=>x.id);
  const wert=id=>mm.has(id)&&c.has(id)?misch(b.get(id),mm.get(id),c.get(id)):mm.get(id)||c.get(id);
  const bleibt=id=>c.has(id)?(mm.has(id)||!b.has(id)):!b.has(id);
  const umgeordnet=!gleich(folge(basis,mm),folge(mein,b)),fuehrt=umgeordnet?mein:akt,folgt=umgeordnet?akt:mein;
  const ids=fuehrt.map(x=>x.id).filter(bleibt);
  folgt.forEach((x,i)=>{if(ids.includes(x.id)||!bleibt(x.id))return;let j=i-1;while(j>=0&&!ids.includes(folgt[j].id))j--;ids.splice(j<0?0:ids.indexOf(folgt[j].id)+1,0,x.id)});
  return ids.map(wert);
 }
 if(mein&&typeof mein==='object'&&!Array.isArray(mein)&&akt&&basis){const r={...akt};for(const k of new Set([...Object.keys(mein),...Object.keys(basis)]))r[k]=misch(basis[k],mein[k],akt[k]);return r}
 return mein;
}
const posText=p=>[p.text+(p.wert?` ____ ${p.einheit}`:''),p.stk&&p.stk+' Stk.',p.opt.join('/')].filter(Boolean).join(' · ');
function unterschiede(a,b){
 const L=[],f=(wo,alt,neu)=>{if(alt!==neu)L.push({wo,alt,neu})};a=a||{blaetter:[]};
 if(a.anlage&&b.anlage){f('Adresse',a.anlage.name,b.anlage.name);f('PLZ',a.anlage.plz,b.anlage.plz);f('Hausverwaltung',a.anlage.hv,b.anlage.hv)}f('Überschrift',a.titel,b.titel);f('Zusatz',a.zusatz||'',b.zusatz||'');
 const paar=(x,y,fn)=>{const m=new Map((x||[]).map(q=>[q.id,q])),n=new Map((y||[]).map(q=>[q.id,q]));
  (y||[]).forEach(q=>fn(m.get(q.id),q));(x||[]).forEach(q=>n.has(q.id)||fn(q,undefined));
  const o=l=>(l||[]).map(q=>q.id).filter(i=>m.has(i)&&n.has(i));return gleich(o(x),o(y))};
 paar(a.blaetter,b.blaetter,(x,y)=>{const bn=(y||x).titel||'Blatt';
  if(!x||!y)f('Blatt',x&&x.titel,y&&y.titel);else{f(bn+' › Name',x.titel,y.titel);f(bn+' › Untertitel',x.unter||'',y.unter||'')}
  paar(x?.gruppen,y?.gruppen,(g,h)=>{const wo=bn+' › '+((h||g).titel||'Gruppe');
   if(g&&h)f(wo+' › Name',g.titel,h.titel);
   const ok=paar(g?.pos,h?.pos,(p,q)=>f(wo,p&&posText(p),q&&posText(q)));
   if(!ok)L.push({wo,alt:undefined,neu:'Reihenfolge der Positionen geändert'});
  });
 });
 return L;
}
const diffHtml=L=>L.length?`<ul class="wdiff">${L.map(d=>`<li><span>${esc(d.wo)}</span>${d.alt!==undefined&&d.alt!==''?`<del>${esc(d.alt)}</del>`:''}${d.neu!==undefined&&d.neu!==''?`<ins>${esc(d.neu)}</ins>`:'<b>entfernt</b>'}</li>`).join('')}</ul>`:'<p class="hint">Keine Unterschiede zum gültigen Protokoll.</p>';
const allePos=v=>v.blaetter.flatMap(b=>b.gruppen.flatMap(g=>g.pos));
const blattPos=b=>b.gruppen.flatMap(g=>g.pos);
const nummern=v=>new Map(allePos(v).map((p,i)=>[p.id,i+1]));
const erledigtPos=(p,x)=>!!(x?.o?.length||(!p.opt.length&&(x?.w||'').trim()));

/* ---- Ansichten ---- */
let sicht='',arg='',tab=0,f=null,ed=null,suche='',alleJahre=false;
const zurueck=(h,t)=>`<div class="top"><a class="back" href="#${h}">‹ ${esc(t)}</a></div>`;
const hinweis=()=>fehler&&navigator.onLine?`<p class="wwarn">${esc(fehler)}</p>`:'';
// Die Wartungen haben ihre eigene Liste: Name, PLZ und Hausverwaltung stehen im Protokoll selbst (data.anlage).
// Nur Protokolle aus der ersten Version (ohne data.anlage) holen den Namen noch aus der Anlagen-Doku.
const vorl=id=>{const v=M.vorlagen.get(id);return v&&!v.data.geloescht?v:undefined};
const anl=id=>{const a=M.vorlagen.get(id)?.data.anlage||objekte().get(id)||[...M.wartungen.values()].find(w=>w.objekt_id===id)?.data.anlage||[...M.vorschlaege.values()].find(p=>p.objekt_id===id)?.data.anlage||{};return{name:a.name||'',plz:a.plz||'',hv:a.hv||''}};
const oName=id=>anl(id).name||'Ohne Adresse';
const alleVorl=()=>[...M.vorlagen.values()].filter(v=>!v.data.geloescht).sort((a,b)=>oName(a.id).localeCompare(oName(b.id),'de',{numeric:true}));
const geloeschte=()=>[...M.vorlagen.values()].filter(v=>v.data.geloescht);
const opsVon=id=>M.ops.filter(o=>o.id===id);
// Mitgelieferte Firmenprotokolle, die noch keiner Anlage zugeordnet sind (oder dort noch in der alten Form stehen)
const offeneVorlagen=()=>(window.WART_VORLAGEN||[]).map(v=>{const P=[...M.vorlagen.values()].filter(t=>v.muster.test(anl(t.id).name));return{v,t:P.find(t=>!t.data.geloescht)||P[0]}}).filter(x=>!x.t||x.t.data.geloescht||!x.t.data.std);
function mailStatus(w){
 const o=opsVon(w.id).find(o=>o.t==='mail');
 if(o)return o.err?{t:'Nicht gesendet: '+o.err,k:'no'}:{t:navigator.onLine?'Wird gesendet…':'Wird gesendet, sobald wieder Netz da ist',k:'no'};
 if(w.gemailt)return{t:'An Firma gesendet am '+zeit(w.gemailt),k:'ok'};
 if(w.data.papier)return{t:'Vom Papierprotokoll übernommen',k:'no'};
 return{t:'Nicht per E-Mail gesendet',k:'no'};
}
const S_={
 liste(){
  const j=new Date().getFullYear(),q=suche.toLowerCase();
  const L=alleVorl().map(v=>({id:v.id,...anl(v.id)})).filter(o=>!q||[o.name,o.plz,o.hv].join(' ').toLowerCase().includes(q)),weg=geloeschte();
  const n=offene().length;
  return zurueck('','Startseite')+`<h2 class="wh">Wartungen</h2>${hinweis()}
  ${n&&admin?`<a class="it wneu" href="#wq"><h3>${n} ${n>1?'Änderungen':'Änderung'} zu bestätigen</h3><div class="m">Vorschläge der Mitarbeiter zu den Protokollen</div></a>`:''}
  ${admin&&offeneVorlagen().length?`<div class="it wneu"><h3>${offeneVorlagen().length} Firmenprotokolle bereit</h3><div class="m">${esc(offeneVorlagen().map(x=>x.v.name).join(', '))}</div><div class="wakt"><button class="btn" data-w="alle">Alle übernehmen</button></div></div>`:''}
  <div class="bar"><input id="wsuche" type="search" placeholder="Adresse, PLZ, Hausverwaltung suchen" aria-label="Suchen" value="${esc(suche)}">${admin?'<button class="btn" data-w="anlneu">+ Neue Anlage</button>':''}</div>
  <div class="wl" id="wliste">${L.map(o=>{const w=fertige(o.id)[0],e=entwurf(o.id),da=w&&(w.data.datum||'').startsWith(j);
   return `<a class="it" href="#w-${esc(o.id)}"><h3>${esc(o.name||'Ohne Adresse')}</h3><div class="m">${esc([o.plz&&'PLZ '+o.plz,w?'zuletzt '+de(w.data.datum)+(w.data.monteur?' · '+w.data.monteur:''):'noch keine Wartung'].filter(Boolean).join(' · '))}</div>
   <div class="wb">${e?'<span class="b1">in Arbeit</span>':''}${da?`<span>${j} erledigt</span>`:`<span class="b2">${j} offen</span>`}</div></a>`}).join('')||`<p class="hint">${q?'Keine Anlage passt zur Suche.':admin?'Noch keine Wartungsanlagen. Lade die Firmenprotokolle oder lege eine neue Anlage an.':'Noch keine Wartungsanlagen.'}</p>`}</div>
  ${admin?'<div class="backup"><p>Fertige Protokolle der Firma aus einer Datei laden (firmenprotokolle.json).</p><label class="btn alt" style="display:inline-grid;place-content:center;position:relative">Protokolle laden<input type="file" id="wdatei" accept="application/json,.json"></label></div>':''}
  ${admin&&weg.length?`<details class="wweg"><summary>Gelöschte Anlagen (${weg.length})</summary>${weg.map(v=>`<div class="wz">${esc(oName(v.id))} <button class="lnk" data-w="zurueck" data-i="${esc(v.id)}">Wiederherstellen</button></div>`).join('')}</details>`:''}`;
 },
 anlage(){
  if(M.vorlagen.get(arg)?.data.geloescht)return zurueck('wartungen','Alle Wartungen')+'<p>Diese Anlage wurde gelöscht.</p>';
  const o=anl(arg),v=vorl(arg),e=entwurf(arg),W=fertige(arg),pr=[...M.vorschlaege.values()].filter(p=>p.objekt_id===arg&&(p.status==='offen'||(p.status==='abgelehnt'&&p.von===who(mail())))).sort((a,b)=>a.erstellt<b.erstellt?1:-1);
  if(!v&&!admin&&!pr.length)return zurueck('wartungen','Alle Wartungen')+'<p>Diese Anlage gibt es nicht (mehr).</p>'; // neue Anlagen legt nur die Administration an
  let k;
  if(v)k=`<div class="wakt"><button class="btn" data-w="start">${e?'Wartung fortsetzen':'Wartung starten'}</button><a class="btn alt" href="#we-${esc(arg)}">Protokoll ändern</a><button class="btn alt" data-w="leer">Leeres PDF</button></div>
   <p class="hint">${esc(allePos(v.data).length)} Positionen${v.data.blaetter.length>1?' auf '+v.data.blaetter.length+' Blättern':''}. Stand ${zeit(v.geaendert)}, bestätigt von ${esc(v.von)}.</p>`;
  else{
   const and=alleVorl();
   k=!admin||pr.some(p=>p.status==='offen')?'<p class="hint">Das Protokoll gilt, sobald die Administration es bestätigt hat.</p>':`<section class="sec"><h2>Womit beginnen?</h2><p class="hint">Danach trägst du die Adresse ein, passt das Protokoll an${admin?' und speicherst es':' und schickst es zur Bestätigung'}.</p><div class="wwahl">
   ${and.map(a=>`<button class="btn alt" data-w="neu" data-q="v${esc(a.id)}">Kopie von ${esc(oName(a.id))}</button>`).join('')}
   <button class="btn alt" data-w="neu" data-q="leer">Leeres Protokoll</button></div></section>`}
  return zurueck('wartungen','Alle Wartungen')+`<h2 class="wh">${v||pr.length?esc(oName(arg)):'Neue Anlage'}</h2>${v&&(o.plz||o.hv)?`<p class="wst">${esc([o.plz&&'PLZ '+o.plz,o.hv&&'Hausverwaltung: '+o.hv].filter(Boolean).join(' · '))}</p>`:''}${hinweis()}${k}
  ${pr.length?`<section class="sec"><h2>Änderungen am Protokoll</h2>${pr.map(p=>`<a class="wz" href="#wd-${esc(p.id)}"><b>${esc(p.von)}</b>, ${zeit(p.erstellt)}<span class="${p.status==='offen'?'b2':''}">${p.status==='offen'?'wartet auf Bestätigung':'abgelehnt'}</span>${p.grund?`<small>${esc(p.grund)}</small>`:''}</a>`).join('')}</section>`:''}
  ${W.length?`<section class="sec"><h2>Frühere Wartungen</h2>${W.map(w=>{const m=mailStatus(w);return `<a class="wz" href="#wv-${esc(w.id)}"><b>${de(w.data.datum)}</b> ${esc(w.data.monteur)}${w.data.korrektur?' · Korrektur':''}<small>${esc(m.t)}</small></a>`}).join('')}</section>`:''}
  ${v&&admin?'<button class="del" data-w="anlweg">Anlage aus den Wartungen löschen</button>':''}`;
 },
 form(){
  const v=f.v,B=v.blaetter;tab=Math.min(tab,B.length-1);const b=B[tab],e=f.e,nr=nummern(v);
  return zurueck('w-'+e.oid,oName(e.oid))+`<h2 class="wh">${esc(oName(e.oid))}</h2>
  <div class="grid"><label class="f">Datum<input type="date" data-e="datum" value="${esc(e.datum)}"></label><label class="f">Monteur<input data-e="monteur" value="${esc(e.monteur)}" autocomplete="off"></label></div>
  <div class="fl"><div class="chips">${Object.entries(ART).map(([k,t])=>`<button class="chip" data-w="art" data-k="${k}" aria-pressed="${e.art.includes(k)}">${t}</button>`).join('')}</div></div>
  ${B.length>1?`<div class="tabs" role="tablist" aria-label="Blätter">${B.map((x,i)=>`<button role="tab" data-w="tab" data-i="${i}" aria-selected="${i===tab}">${esc(x.titel)}<small id="wz${i}">${stand(x)}</small></button>`).join('')}</div>`:''}
  <section class="sec"><h2>${esc(b.titel)} ${b.unter?`<span class="no">${esc(b.unter)}</span>`:''}<span class="no" id="wzz">${stand(b)}</span></h2>
  ${b.gruppen.map(g=>`<h3 class="wg">${esc(g.titel)}</h3>${g.pos.map(p=>{const x=e.p[p.id]||{};
   return `<div class="wp" data-p="${esc(p.id)}"><div class="wt"><i>${nr.get(p.id)}</i><span>${esc(p.text)}${p.stk&&p.stk!=='1'?` <small>${esc(p.stk)} Stk.</small>`:''}</span></div>
   <div class="wo">${p.opt.map(k=>`<button class="chip" data-w="opt" data-k="${k}" aria-pressed="${(x.o||[]).includes(k)}">${LEG[k]}</button>`).join('')}
   ${p.wert?`<label class="ww"><input data-x="w" value="${esc(x.w||'')}" ${p.einheit?'inputmode="decimal"':''} aria-label="Wert zu ${esc(p.text)}">${esc(p.einheit)}</label>`:''}
   ${x.n===undefined?`<button class="lnk" data-w="bem">+ Mangel / Bemerkung</button>`:''}</div>
   ${x.n!==undefined?`<label class="f">Mangel / Bemerkung<textarea data-x="n" rows="2">${esc(x.n)}</textarea></label>`:''}</div>`}).join('')}`).join('')}
  <label class="f fl">Bemerkungen${B.length>1?' zu '+esc(b.titel):''}<textarea data-b="${esc(b.id)}">${esc(e.bl[b.id]||'')}</textarea></label></section>
  ${tab<B.length-1?`<button class="btn alt backbot" data-w="tab" data-i="${tab+1}">Weiter zu ${esc(B[tab+1].titel)} ›</button>`:`<section class="sec"><h2>Unterschriften</h2><div class="fl"><span>Wartungsmonteur</span><canvas id="wsig" class="wsig" role="img" aria-label="Unterschrift Wartungsmonteur"></canvas><button class="lnk" data-w="sigweg" data-k="sig">Unterschrift löschen</button></div>
   <div class="fl"><span>Anlagenbetreiber</span><button class="chip" data-w="nanw" aria-pressed="${!!e.nanw}">nicht anwesend</button>${e.nanw?'':`<canvas id="wsig2" class="wsig" role="img" aria-label="Unterschrift Anlagenbetreiber"></canvas><button class="lnk" data-w="sigweg" data-k="sig2">Unterschrift löschen</button>`}</div></section>`}
  <div class="wgo"><button class="btn alt" data-w="pdfe">PDF ansehen</button><button class="btn" data-w="fertig">An Firma senden</button></div>
  <button class="del" data-w="weg">Angefangene Wartung verwerfen</button>`;
 },
 fertig(){
  const w=M.wartungen.get(arg);if(!w)return zurueck('wartungen','Alle Wartungen')+'<p>Diese Wartung gibt es nicht (mehr).</p>';
  const d=w.data,m=mailStatus(w),nr=nummern(d.vorlage);
  return zurueck('w-'+w.objekt_id,d.anlage.name)+`<h2 class="wh">${esc(d.anlage.name)}</h2><p class="wst"><b>${de(d.datum)}</b> · ${esc(d.monteur||'ohne Monteur')}${d.art?.length?' · '+d.art.map(k=>ART[k]).join(', '):''}<br>${esc(m.t)}</p>
  <div class="wakt"><button class="btn" data-w="pdfw">PDF öffnen</button>${m.k==='ok'||w.data.papier||opsVon(w.id).some(o=>o.t==='mail')?'':'<button class="btn alt" data-w="nochmal">An Firma senden</button>'}${w.gemailt&&!opsVon(w.id).some(o=>o.t==='mail')?'<button class="btn alt" data-w="nochmal">Erneut senden</button>':''}${vorl(w.objekt_id)?'<button class="btn alt" data-w="korr">Korrigieren</button>':''}</div>
  ${d.vorlage.blaetter.map(b=>{const z=b.gruppen.flatMap(g=>g.pos.map(p=>{const x=d.p[p.id];return x&&(x.o?.length||x.w||x.n)?`<li><i>${nr.get(p.id)}</i><span>${esc(p.text)}</span><b>${esc([...(x.o||[]).map(k=>LEG[k]),x.w&&x.w+' '+p.einheit].filter(Boolean).join(', '))}</b>${x.n?`<small>${esc(x.n)}</small>`:''}</li>`:''})).join('');
   return z||d.bl?.[b.id]?`<section class="sec"><h2>${esc(b.titel)}</h2><ol class="wl2">${z}</ol>${d.bl?.[b.id]?`<p>${esc(d.bl[b.id])}</p>`:''}</section>`:''}).join('')||'<p class="hint">Bei dieser Wartung ist nichts angekreuzt.</p>'}
  ${admin?'<button class="del" data-w="loesch">Wartung löschen</button>':''}`;
 },
 edit(){
  const d=ed.d,B=d.blaetter;tab=Math.max(0,Math.min(tab,B.length-1));const b=B[tab];
  return zurueck(ed.basis?'w-'+ed.oid:'wartungen',ed.basis?oName(ed.oid):'Alle Wartungen')+`<h2 class="wh">${ed.basis?'Protokoll ändern':'Neues Protokoll'}</h2><p class="wst">${admin?'Deine Änderungen gelten sofort nach dem Speichern.':'Deine Änderungen gelten erst, wenn die Administration sie bestätigt hat.'}</p>
  <div class="grid"><label class="f">Adresse<input id="wadr" data-d="anlage.name" value="${esc(d.anlage.name)}" placeholder="z. B. Floragasse 3"></label><label class="f">PLZ<input data-d="anlage.plz" value="${esc(d.anlage.plz)}" inputmode="numeric" maxlength="5"></label><label class="f">Hausverwaltung<input data-d="anlage.hv" value="${esc(d.anlage.hv)}"></label></div>
  <div class="tabs" role="tablist" aria-label="Blätter">${B.map((x,i)=>`<button role="tab" data-w="tab" data-i="${i}" aria-selected="${i===tab}">${esc(x.titel||'Blatt')}</button>`).join('')}<button class="addst" data-w="blneu">+ Blatt</button></div>
  ${b?`<section class="sec"><div class="grid"><label class="f">Blatt<input data-d="b.titel" value="${esc(b.titel)}"></label><label class="f">Untertitel, z. B. Kesseltyp<input data-d="b.unter" value="${esc(b.unter)}"></label></div>
  ${b.gruppen.map((g,gi)=>`<div class="wgr"><label class="f">Gruppe<input data-d="g.titel" data-g="${gi}" value="${esc(g.titel)}"></label>
   ${g.pos.map((p,pi)=>`<div class="wpe" data-g="${gi}" data-i="${pi}"><label class="f">Position<input data-d="p.text" value="${esc(p.text)}"></label>
    <div class="wo">${BST.map(k=>`<button class="chip" data-w="eopt" data-k="${k}" aria-pressed="${p.opt.includes(k)}" title="${LEG[k]}" aria-label="${LEG[k]}">${k}</button>`).join('')}</div>
    <div class="wo"><label class="ww">Stk.<input data-d="p.stk" value="${esc(p.stk)}" inputmode="numeric"></label><label class="wc"><input type="checkbox" data-d="p.wert" ${p.wert?'checked':''}>Messwert</label>${p.wert?`<label class="ww">in<input data-d="p.einheit" value="${esc(p.einheit)}" placeholder="bar"></label>`:''}
    <span class="wm"><button data-w="hoch" aria-label="Nach oben" ${pi?'':'disabled'}>▲</button><button data-w="runter" aria-label="Nach unten" ${pi<g.pos.length-1?'':'disabled'}>▼</button><button class="del" data-w="pweg">Entfernen</button></span></div></div>`).join('')}
   <div class="wakt"><button class="btn alt" data-w="pneu" data-g="${gi}">+ Position</button><button class="del" data-w="gweg" data-g="${gi}">Gruppe entfernen</button></div></div>`).join('')}
  <div class="wakt"><button class="btn alt" data-w="gneu">+ Gruppe</button>${B.length>1?'<button class="del" data-w="blweg">Blatt entfernen</button>':''}</div>
  <p class="hint">${BST.map(k=>k+' = '+LEG[k]).join(', ')}</p></section>`:''}
  <section class="sec"><h2>Kopf des Protokolls</h2><label class="f fl">Überschrift<input data-d="titel" value="${esc(d.titel)}"></label><label class="f fl">Zusatz, z. B. Wartung der Gas-Heizzentrale lt. Wartungsvertrag<input data-d="zusatz" value="${esc(d.zusatz||'')}"></label></section>
  <section class="sec"><h2>Deine Änderungen</h2><div id="wdf"></div>${admin?'':`<label class="f fl">Nachricht an die Administration<textarea data-k="1" placeholder="z. B. Kesselpumpe wurde getauscht">${esc(ed.kommentar)}</textarea></label>`}</section>
  <div class="wgo"><button class="btn alt" data-w="ezur">Verwerfen</button><button class="btn" data-w="esp">${admin?'Protokoll speichern':'Zur Bestätigung schicken'}</button></div>`;
 },
 offen(){
  const L=offene();
  return zurueck('wartungen','Alle Wartungen')+`<h2 class="wh">Änderungen bestätigen</h2>${hinweis()}<div class="wl">${L.map(p=>`<a class="it" href="#wd-${esc(p.id)}"><h3>${esc(oName(p.objekt_id))}</h3><div class="m">${esc(p.von)}, ${zeit(p.erstellt)}${p.kommentar?' · '+esc(p.kommentar):''}</div></a>`).join('')||'<p class="hint">Alles erledigt. Es wartet keine Änderung.</p>'}</div>`;
 },
 vorschlag(){
  const p=M.vorschlaege.get(arg);if(!p)return zurueck('wartungen','Alle Wartungen')+'<p>Diesen Vorschlag gibt es nicht (mehr).</p>';
  const offen=p.status==='offen',neu=offen?ziel(p):p.data,alt=offen?M.vorlagen.get(p.objekt_id)?.data:p.basis;
  return zurueck(admin&&offen?'wq':'w-'+p.objekt_id,admin&&offen?'Alle Änderungen':oName(p.objekt_id))+`<h2 class="wh">${esc(oName(p.objekt_id))}</h2>${hinweis()}
  <p class="wst">Vorgeschlagen von <b>${esc(p.von)}</b> am ${zeit(p.erstellt)}${p.kommentar?`<br>„${esc(p.kommentar)}“`:''}</p>
  <section class="sec"><h2>${alt?'Was sich ändert':'Neues Protokoll'}</h2>${diffHtml(unterschiede(alt,neu))}</section>
  ${offen?admin?`<section class="sec"><label class="f">Grund, falls du ablehnst<textarea id="wgrund"></textarea></label></section><div class="wgo"><button class="btn alt" data-w="nein">Ablehnen</button><button class="btn" data-w="ja">Bestätigen</button></div>`:'<p class="hint">Wartet auf die Bestätigung der Administration.</p>'
  :`<p class="wst">${p.status==='bestaetigt'?'Bestätigt':'Abgelehnt'} von ${esc(p.entschieden_von)} am ${zeit(p.entschieden)}${p.grund?': '+esc(p.grund):''}</p>`}`;
 }
};
const ziel=p=>{const a=M.vorlagen.get(p.objekt_id)?.data;return a?misch(p.basis||{blaetter:[]},p.data,a):p.data};
const stand=b=>{const p=blattPos(b);return p.filter(x=>erledigtPos(x,f.e.p[x.id])).length+' / '+p.length};

function zeichnen(oben){
 const y=scrollY;R.innerHTML=S_[sicht]();
 if(sicht==='form')unterschrift();if(sicht==='edit')diffZeigen();
 scrollTo(0,oben?0:y);
}
// Nach einem Abgleich: offene Eingaben nie überschreiben
function neuZeichnen(){if(R.hidden||!unlocked()||sicht==='form'||sicht==='edit'||(R.contains(document.activeElement)&&/INPUT|TEXTAREA/.test(document.activeElement.tagName)))return;zeichnen()}

let lauf=0;
async function route(){
 const n=++lauf,h=location.hash;await sichern();
 if(geladen!==mail())await laden();
 if(n!==lauf||!unlocked())return;
 const m=h.match(/^#w([a-z]?)-([a-z0-9]+)$/);arg=m?m[2]:'';const vor=sicht+arg;
 sicht=h==='#wq'?'offen':!m?'liste':({'':'anlage',f:'form',v:'fertig',e:'edit',d:'vorschlag'})[m[1]]||'liste';
 if(sicht==='offen'&&!admin)sicht='liste';
 if(sicht==='form'){const e=M.entwuerfe.get(arg),v=e&&vorl(e.oid);if(!e||!v||e.owner!==mail()){location.replace('#wartungen');return}f={e,v:v.data,version:v.version};tab=0;jspdf().catch(()=>{})}
 if(sicht==='edit'){
  const g=await kv('edit:'+mail()+':'+arg),v=vorl(arg);if(n!==lauf)return;
  if(!v&&(!g||!admin)){location.replace('#w-'+arg);return}
  ed=g||{oid:arg,basis:v.data,version:v.version,d:klon(v.data),kommentar:''};ed.owner=mail();for(const x of [ed.basis,ed.d])if(x&&!x.anlage)x.anlage=anl(arg);tab=0}
 zeichnen(true);
}
function sperren(){lauf++;sichern();R.innerHTML='';sicht='';f=ed=null;geladen='';admin=false;$('wcnt').hidden=true;LAGER.forEach(n=>M[n]=new Map());M.ops=[]}

/* ---- Speichern am Gerät ---- */
let sT=null,schmutzig=false;
function merken(){schmutzig=true;clearTimeout(sT);sT=setTimeout(sichern,300)}
async function sichern(){
 clearTimeout(sT);if(!schmutzig)return;schmutzig=false;
 try{if(sicht==='form'&&f){const e=klon(f.e);M.entwuerfe.set(e.id,f.e);await tx(['entwuerfe'],'readwrite',s=>{s('entwuerfe').put(e)})}
  else if(sicht==='edit'&&ed)await setKv('edit:'+ed.owner+':'+ed.oid,klon(ed))}
 catch(e){console.log(e);toast('Speichern am Gerät fehlgeschlagen')}
}
addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')sichern()});
addEventListener('pagehide',sichern);
const diffZeigen=()=>{const e=$('wdf');if(e)e.innerHTML=ed.version||ed.basis?diffHtml(unterschiede(ed.basis,ed.d)):'<p class="hint">Neues Protokoll mit '+allePos(ed.d).length+' Positionen.</p>'};

/* ---- Eingaben ---- */
R.addEventListener('input',e=>{const t=e.target,q=t.dataset;
 if(t.id==='wsuche'){suche=t.value;const x=document.createElement('div');x.innerHTML=S_.liste();$('wliste').innerHTML=x.querySelector('#wliste').innerHTML;return}
 if(sicht==='form'){const p=t.closest('[data-p]');
  if(q.e)f.e[q.e]=t.value;else if(q.b)f.e.bl[q.b]=t.value;else if(q.x&&p)(f.e.p[p.dataset.p]||={})[q.x]=t.value;else return;
  merken()}
 else if(sicht==='edit'){
  if(q.k){ed.kommentar=t.value;merken();return}if(!q.d)return;
  const z=t.closest('.wpe'),b=ed.d.blaetter[tab],[a,k]=q.d.split('.');
  const o=a==='anlage'?ed.d.anlage:a==='b'?b:a==='g'?b.gruppen[q.g]:a==='p'?b.gruppen[z.dataset.g].pos[z.dataset.i]:ed.d;
  o[k||a]=t.type==='checkbox'?t.checked:t.value;merken();diffZeigen();
  if(t.type==='checkbox')zeichnen()}
});
// Firmenprotokolle kommen aus einer Datei, damit Kundendaten nicht öffentlich auf der Webseite liegen
R.addEventListener('change',async e=>{
 if(e.target.id!=='wdatei')return;const d=e.target.files[0];e.target.value='';if(!d||!admin)return;
 try{const j=JSON.parse(await d.text());if(j.app!=='hsg-protokolle'||!Array.isArray(j.protokolle))throw 0;
  window.WART_VORLAGEN=j.protokolle.map(v=>({...v,muster:new RegExp(v.muster,'i')}))}
 catch(x){toast('Diese Datei enthält keine Firmenprotokolle');return}
 zeichnen();offeneVorlagen().length?A.alle():toast('Alle Protokolle aus der Datei sind schon übernommen');
});
const neuPos=()=>({id:'n'+nid(),text:'',opt:['O','M'],stk:'1',wert:false,einheit:''});
const A={
 async start(){let e=entwurf(arg);if(!e){e={id:nid(),oid:arg,owner:mail(),datum:heute(),monteur:await kv('monteur:'+mail())||who(mail()),art:['W'],p:{},bl:{},sig:''};M.entwuerfe.set(e.id,e);await tx(['entwuerfe'],'readwrite',s=>{s('entwuerfe').put(e)})}location.hash='wf-'+e.id},
 async neu(b){const q=b.dataset.q;let d;
  if(q==='leer')d={std:1,titel:'Wartungs- und Inspektionsprotokoll',zusatz:'',blaetter:[{id:'n'+nid(),titel:'Kessel',unter:'',gruppen:[{id:'n'+nid(),titel:'Kessel',pos:[neuPos()]}]}]};
  else d=klon(M.vorlagen.get(q.slice(1)).data);
  d.anlage={name:'',plz:'',hv:''};
  await setKv('edit:'+mail()+':'+arg,{oid:arg,basis:null,version:0,d,kommentar:''});location.hash='we-'+arg},
 anlneu(){location.hash='w-'+nid()},
 anlweg(){const id=arg,v=vorl(id);ask('Anlage löschen?',`„${oName(id)}“ verschwindet mit Protokoll und früheren Wartungen aus der Wartungsliste aller Geräte. Die Administration kann sie wiederherstellen. In der Anlagen-Doku ändert sich nichts.`,()=>online(async()=>{await vorlageSpeichern(id,{...v.data,anlage:anl(id),geloescht:true},v.version);await laden();location.hash='wartungen';toast('Anlage gelöscht');window.APP.sync()}),'Löschen')},
 zurueck(b){const id=b.dataset.i,v=M.vorlagen.get(id);return online(async()=>{const {geloescht,...d}=v.data;await vorlageSpeichern(id,d,v.version);await laden();zeichnen();toast('Wiederhergestellt');window.APP.sync()})},
 tab(b){tab=+b.dataset.i;zeichnen();const t=R.querySelector('.tabs');if(t)scrollTo(0,t.getBoundingClientRect().top+scrollY-90)},
 art(b){um(f.e.art,b);merken()},
 opt(b){const p=b.closest('[data-p]').dataset.p,x=f.e.p[p]||={},o=x.o||(x.o=[]),k=b.dataset.k,i=o.indexOf(k);
  if(i>=0)o.splice(i,1);else x.o=/[JN]/.test(k)?[k]:[...o.filter(y=>!/[JN]/.test(y)&&!(k==='M'&&y==='O')&&!(k==='O'&&y==='M')),k];
  b.parentNode.querySelectorAll('[data-w=opt]').forEach(c=>c.setAttribute('aria-pressed',x.o.includes(c.dataset.k)));
  const s=stand(f.v.blaetter[tab]);$('wzz').textContent=s;if($('wz'+tab))$('wz'+tab).textContent=s;merken()},
 bem(b){const p=b.closest('[data-p]').dataset.p;(f.e.p[p]||={}).n='';zeichnen();R.querySelector(`[data-p="${CSS.escape(p)}"] textarea`)?.focus();merken()},
 sigweg(b){f.e[b.dataset.k]='';merken();unterschrift()},
 nanw(){f.e.nanw=!f.e.nanw;if(f.e.nanw)f.e.sig2='';merken();zeichnen()},
 leer(){zeigePdf({id:'leer',objekt_id:arg,data:{leer:true,datum:'',monteur:'',art:[],p:{},bl:{},anlage:anl(arg),vorlage:M.vorlagen.get(arg).data}})},
 alle(){const L=offeneVorlagen(),um=L.filter(x=>x.t&&!x.t.data.geloescht);
  ask('Firmenprotokolle übernehmen?',`Diese ${L.length} Anlagen kommen in die Wartungsliste: ${L.map(x=>x.v.name).join(', ')}. Die Anlagen-Doku bleibt unverändert.`+(um.length?` Auf die einheitliche Form umgestellt: ${um.map(x=>x.v.name).join(', ')}. Eigene Änderungen an diesen Protokollen gehen dabei verloren.`:''),()=>online(async()=>{
   for(const {v,t} of L)await vorlageSpeichern(t?.id||nid(),{...v.daten,anlage:{name:v.name,plz:v.plz,hv:v.hv}},t?.version||0,v);
   await laden();zeichnen();toast(L.length+' Protokolle übernommen');window.APP.sync()}),'Übernehmen')},
 weg(){ask('Wartung verwerfen?','Alles, was du bei dieser angefangenen Wartung eingetragen hast, wird gelöscht.',async()=>{const o=f.e.oid;schmutzig=false;clearTimeout(sT);await tx(['entwuerfe'],'readwrite',s=>{s('entwuerfe').delete(f.e.id)});M.entwuerfe.delete(f.e.id);location.hash='w-'+o},'Verwerfen')},
 pdfe(){zeigePdf(abschluss())},
 pdfw(){zeigePdf(M.wartungen.get(arg))},
 fertig(){
  if(!f.e.datum||!f.e.monteur.trim()){toast('Bitte Datum und Monteur eintragen');scrollTo(0,0);return}
  const n=allePos(f.v).filter(p=>!erledigtPos(p,f.e.p[p.id])).length,os=!f.e.sig;
  ask('An Firma senden?',(n?`${n} Position${n>1?'en sind':' ist'} noch offen. `:'')+(os?'Die Unterschrift des Monteurs fehlt noch. ':'')+'Nach dem Senden lässt sich die Wartung nicht mehr ändern, nur noch als Korrektur neu schicken.',async()=>{
   const w=abschluss(),e=f.e;schmutzig=false;clearTimeout(sT);
   await tx(['wartungen','entwuerfe','outbox','kv'],'readwrite',s=>{s('wartungen').put(w);s('entwuerfe').delete(e.id);einreihen(s,{t:'fertig',id:w.id,oid:e.oid,data:w.data});einreihen(s,{t:'mail',id:w.id,k:w.id});s('kv').put(e.monteur,'monteur:'+mail())});
   await laden();location.hash='wv-'+w.id;toast(navigator.onLine?'Wartung wird gesendet':'Gespeichert. Wird gesendet, sobald wieder Netz da ist');window.APP.sync()},'Senden')},
 async nochmal(){await tx(['outbox'],'readwrite',s=>{einreihen(s,{t:'mail',id:arg,k:arg+'-'+nid()})});await laden();zeichnen();window.APP.sync()},
 async korr(){const w=M.wartungen.get(arg),d=w.data;const g=()=>{const e={id:nid(),oid:w.objekt_id,owner:mail(),datum:d.datum,monteur:d.monteur,art:d.art||[],p:klon(d.p),bl:klon(d.bl||{}),sig:d.sig||'',sig2:d.sig2||'',nanw:!!d.nanw,korrektur:w.id};
   const a=entwurf(w.objekt_id);return tx(['entwuerfe'],'readwrite',s=>{if(a)s('entwuerfe').delete(a.id);s('entwuerfe').put(e)}).then(laden).then(()=>{location.hash='wf-'+e.id})};
  entwurf(w.objekt_id)?ask('Angefangene Wartung ersetzen?','Zu dieser Anlage gibt es schon eine angefangene Wartung. Sie wird durch die Korrektur ersetzt.',g,'Ersetzen'):g()},
 loesch(){const w=M.wartungen.get(arg);ask('Wartung löschen?',`Die Wartung vom ${de(w.data.datum)} wird auf allen Geräten gelöscht.`,()=>online(async()=>{await rpc('wartung_loeschen',{p_id:w.id});await tx(['wartungen'],'readwrite',s=>{s('wartungen').delete(w.id)});await laden();location.hash='w-'+w.objekt_id}),'Löschen')},
 // Protokoll bearbeiten
 blneu(){ed.d.blaetter.push({id:'n'+nid(),titel:'Neues Blatt',unter:'',gruppen:[{id:'n'+nid(),titel:'Geräte',pos:[neuPos()]}]});tab=ed.d.blaetter.length-1;eAend()},
 blweg(){ask('Blatt entfernen?',`„${ed.d.blaetter[tab].titel}“ mit allen Positionen wird aus dem Protokoll genommen.`,()=>{ed.d.blaetter.splice(tab,1);eAend()},'Entfernen')},
 gneu(){ed.d.blaetter[tab].gruppen.push({id:'n'+nid(),titel:'',pos:[neuPos()]});eAend()},
 gweg(b){const G=ed.d.blaetter[tab].gruppen,g=G[b.dataset.g];ask('Gruppe entfernen?',`„${g.titel||'Gruppe'}“ mit ${g.pos.length} Positionen wird aus dem Protokoll genommen.`,()=>{G.splice(b.dataset.g,1);eAend()},'Entfernen')},
 pneu(b){const i=b.dataset.g,P=ed.d.blaetter[tab].gruppen[i].pos;P.push(neuPos());eAend();R.querySelector(`.wpe[data-g="${i}"][data-i="${P.length-1}"] input`)?.focus()},
 pweg(b){const [P,i]=ort(b);P.splice(i,1);eAend()},
 hoch(b){const [P,i]=ort(b);P.splice(i-1,0,P.splice(i,1)[0]);eAend()},
 runter(b){const [P,i]=ort(b);P.splice(i+1,0,P.splice(i,1)[0]);eAend()},
 eopt(b){const [P,i]=ort(b);um(P[i].opt,b);P[i].opt.sort((a,c)=>BST.indexOf(a)-BST.indexOf(c));merken();diffZeigen()},
 ezur(){ask('Änderungen verwerfen?','Das gültige Protokoll bleibt, wie es ist.',async()=>{schmutzig=false;clearTimeout(sT);const o=ed.oid;await setKv('edit:'+mail()+':'+o,null);location.hash='w-'+o},'Verwerfen')},
 async esp(){
  const d=ed.d,oid=ed.oid;
  if(!d.anlage.name.trim()){toast('Bitte zuerst die Adresse eintragen');$('wadr')?.focus();return}
  if(!allePos(d).length||allePos(d).some(p=>!p.text.trim()||!(p.opt.length||p.wert))){toast('Jede Position braucht einen Text und mindestens einen Buchstaben oder Messwert');return}
  if(ed.basis&&!unterschiede(ed.basis,d).length){toast('Du hast noch nichts geändert');return}
  const fertig=async t=>{schmutzig=false;clearTimeout(sT);await setKv('edit:'+mail()+':'+oid,null);await laden();location.hash='w-'+oid;toast(t);window.APP.sync()};
  if(admin)return online(async()=>{
   const akt=M.vorlagen.get(oid);let data=d,v=ed.version;
   if(akt&&akt.version!==v){data=misch(ed.basis||{blaetter:[]},d,akt.data);v=akt.version}
   await vorlageSpeichern(oid,data,v);
   await fertig('Protokoll gespeichert')});
  const p={id:nid(),objekt_id:oid,basis:ed.basis,data:d,kommentar:ed.kommentar.trim(),status:'offen',von:who(mail()),erstellt:new Date().toISOString(),grund:''};
  await tx(['vorschlaege','outbox'],'readwrite',s=>{s('vorschlaege').put(p);einreihen(s,{t:'vorschlag',id:p.id,oid,basis:p.basis,data:d,kommentar:p.kommentar})});
  await fertig('Zur Bestätigung geschickt')},
 ja(){const p=M.vorschlaege.get(arg);online(async()=>{await rpc('wartung_entscheiden',{p_id:p.id,p_ok:true,p_data:ziel(p),p_version:M.vorlagen.get(p.objekt_id)?.version||0,p_grund:''});await erledigt('Bestätigt. Das neue Protokoll gilt ab jetzt')})},
 nein(){const p=M.vorschlaege.get(arg),g=$('wgrund').value.trim();online(async()=>{await rpc('wartung_entscheiden',{p_id:p.id,p_ok:false,p_data:null,p_version:0,p_grund:g});await erledigt('Abgelehnt. Das Protokoll bleibt, wie es war')})}
};
// Speichert ein Protokoll als Administration, bei Firmenprotokollen samt den alten Eintragungen vom Papier
async function vorlageSpeichern(id,data,version,firma){
 const nv=await rpc('wartung_vorlage_speichern',{p_id:id,p_data:data,p_version:version}),jetzt=new Date().toISOString();
 await tx(['vorlagen','wartungen','outbox'],'readwrite',s=>{s('vorlagen').put({id,data,version:nv,von:who(mail()),geaendert:jetzt});
  (firma?.frueher||[]).forEach(a=>{const wid='alt'+id+a.datum.replace(/-/g,'');if(M.wartungen.has(wid))return;
   const w={id:wid,objekt_id:id,von:who(mail()),erstellt:jetzt,data:{art:[],...a,papier:true,anlage:data.anlage,vorlage:firma.daten}};s('wartungen').put(w);einreihen(s,{t:'fertig',id:wid,oid:id,data:w.data})})});
}
const erledigt=async t=>{if(laeuft)await laeuft;await sync();location.hash=offene().length?'wq':'wartungen';toast(t)};
const um=(l,b)=>{const i=l.indexOf(b.dataset.k);i<0?l.push(b.dataset.k):l.splice(i,1);b.setAttribute('aria-pressed',i<0)};
const ort=b=>{const z=b.closest('.wpe');return[ed.d.blaetter[tab].gruppen[z.dataset.g].pos,+z.dataset.i]};
const eAend=()=>{merken();zeichnen()};
let amWerk=false;
async function online(fn){
 if(amWerk)return;if(!navigator.onLine){toast('Dafür brauchst du eine Internetverbindung');return}
 amWerk=true;try{await fn()}catch(e){console.log(e);toast(e.status?e.message+(e.status===400?'. Bitte noch einmal versuchen':''):'Server nicht erreichbar');sync()}finally{amWerk=false}
}
R.addEventListener('click',e=>{const b=e.target.closest('[data-w]');if(b)Promise.resolve(A[b.dataset.w](b)).catch(x=>{console.log(x);toast(x?.message||'Das hat nicht geklappt')})});

/* ---- Unterschrift ---- */
function unterschrift(){feld('wsig','sig');feld('wsig2','sig2')}
function feld(id,key){
 const c=$(id);if(!c)return;const r=c.getBoundingClientRect(),k=2;c.width=r.width*k;c.height=r.height*k;const g=c.getContext('2d');
 g.scale(k,k);g.lineWidth=2.2;g.lineCap=g.lineJoin='round';g.strokeStyle='#10141c';
 if(f.e[key]){const i=new Image();i.onload=()=>{const s=Math.min(r.width/i.width,r.height/i.height);g.drawImage(i,0,0,i.width*s,i.height*s)};i.src=f.e[key]}
 let an=false;const p=e=>{const q=c.getBoundingClientRect();return[e.clientX-q.left,e.clientY-q.top]};
 c.onpointerdown=e=>{an=true;try{c.setPointerCapture(e.pointerId)}catch(x){}g.beginPath();g.moveTo(...p(e));g.lineTo(...p(e));g.stroke()};
 c.onpointermove=e=>{if(!an)return;g.lineTo(...p(e));g.stroke()};
 c.onpointerup=c.onpointercancel=()=>{if(!an)return;an=false;f.e[key]=c.toDataURL('image/png');merken()};
}

/* ---- PDF ---- */
const abschluss=()=>{const e=f.e;return{id:e.id,objekt_id:e.oid,von:who(mail()),erstellt:new Date().toISOString(),
 data:klon({datum:e.datum,monteur:e.monteur.trim(),art:e.art,p:e.p,bl:e.bl,sig:e.sig,sig2:e.sig2,nanw:e.nanw,korrektur:e.korrektur,anlage:anl(e.oid),vorlage:f.v,version:f.version})}};
const dateiname=w=>'Wartung_'+(w.data.anlage.name.replace(/[äöüÄÖÜß]/g,c=>({ä:'ae',ö:'oe',ü:'ue',Ä:'Ae',Ö:'Oe',Ü:'Ue',ß:'ss'})[c]).replace(/[^A-Za-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,50)||'Anlage')+'_'+(w.data.leer?'leer':w.data.datum||heute())+(w.data.korrektur?'_Korrektur':'')+'.pdf';
let jsP=null;
const jspdf=()=>window.jspdf?Promise.resolve():jsP||(jsP=new Promise((ok,no)=>{const s=document.createElement('script');s.src='jspdf.umd.min.js';s.onload=ok;s.onerror=()=>{jsP=null;no(Error('Die PDF-Funktion konnte nicht geladen werden'))};document.head.append(s)}));
async function pdfBauen(w){
 await jspdf();
 const D=w.data,v=D.vorlage,d=new window.jspdf.jsPDF({unit:'mm',format:'a4',compress:true}),L=12,RE=198,BR=RE-L,U=286;
 const c=s=>String(s??'').replace(/[^\n\x20-\x7e\xa0-\xff–—„“”‚‘’€•…]/g,'?');
 const T=(s,x,y,g=8,o={})=>{d.setFont('helvetica',o.b?'bold':'normal');d.setFontSize(g);d.setTextColor(...(o.f||[17,17,17]));d.text(Array.isArray(s)?s:c(s),x,y,{align:o.a||'left',angle:o.w})};
 const passt=(s,b,g,fett)=>{d.setFont('helvetica',fett?'bold':'normal');d.setFontSize(g);while(g>5&&d.getTextWidth(c(s))>b)d.setFontSize(g-=.25);return g};
 const um_=(s,b,g)=>{d.setFont('helvetica','normal');d.setFontSize(g);return d.splitTextToSize(c(s),b)};
 const K=(x,y,b,h)=>d.rect(x,y,b,h),GR=[165,165,165],BL=[38,38,160];
 d.setLineWidth(.2);d.setDrawColor(30);
// Eine Form für alle Anlagen: gleiche Spalten, gleiche Reihenfolge
 const OP=[...'OPERWTMJN'],cO=5.4,cS=8,cB=76,xS=L+8+cB,xO=xS+cS,xM=xO+OP.length*cO,cM=RE-xM,h=4.8,nr=nummern(v);
 let y=0,erste=true;
 const kopf=tabelle=>{const ad=(D.anlage.plz?D.anlage.plz+' ':'')+D.anlage.name;
  if(!erste){d.addPage();d.addImage(window.WART_LOGO,'JPEG',L,9,30.1,15,'logo');T(ad,RE,15,passt(ad,130,11,1),{b:1,a:'right'});T(v.titel+(D.leer?'':', '+de(D.datum)),RE,20.5,8.5,{a:'right'});y=27}else{
  d.addImage(window.WART_LOGO,'JPEG',L,10,60.2,30,'logo');T(v.titel,RE,15,12.5,{b:1,a:'right'});if(v.zusatz)T(v.zusatz,RE,20.5,passt(v.zusatz,120,8.5),{a:'right'});
  T(ad,RE,29,passt(ad,120,13,1),{b:1,a:'right'});if(D.anlage.hv)T('Hausverwaltung: '+D.anlage.hv,RE,35,passt('Hausverwaltung: '+D.anlage.hv,120,9.5),{a:'right'});
  if(D.korrektur)T('Korrektur',RE,40,9,{b:1,a:'right',f:[190,30,30]});
  y=43}
  if(tabelle===false)return;const k=18,z=(t,w,yy)=>{T(t,L+2,yy,8.5);T(w||'______________________',L+20,yy,passt(w||'',cB-20,9.5,1),{b:!!w})};K(L,y,8+cB+cS,k);z('Datum',D.leer?'':de(D.datum),y+5);z('Monteur',D.monteur,y+10);
  T('Art',L+2,y+15,8.5);let ax=L+20;Object.entries(ART).forEach(([a,t])=>{K(ax,y+12.3,3,3);if((D.art||[]).includes(a)){d.setLineWidth(.5);d.line(ax+.6,y+13.8,ax+1.3,y+14.6);d.line(ax+1.3,y+14.6,ax+2.5,y+12.9);d.setLineWidth(.2)}T(t,ax+4,y+15,8.5);ax+=22});
  T('Stk.',xS+cS/2,y+k-1.5,7.5,{a:'center'});
  OP.forEach((o,i)=>{K(xO+i*cO,y,cO,k);T(LEG[o],xO+i*cO+3.7,y+k-1,7.5,{w:90})});K(xM,y,cM,k);T('Mängel / Bemerkung',xM+cM/2,y+k-2,8.5,{b:1,a:'center'});y+=k;erste=false};
 kopf();
 const band=(t,u,fort)=>{d.setFillColor(214,226,248);d.rect(L,y,BR,h+.6,'FD');T(t+(fort?' (Fortsetzung)':''),L+9,y+4.1,9.5,{b:1});if(u)T(u,RE-2,y+4.1,passt(u,95,8.5),{a:'right'});y+=h+.6};
 v.blaetter.forEach(b=>{if(y+h*3.2>U)kopf();band(b.titel,b.unter);const neu=()=>{kopf();band(b.titel,b.unter,1)};
  b.gruppen.forEach(g=>{if(y+h*2>U)neu();if(g.titel){d.setFillColor(242,243,246);d.rect(L,y,BR,h,'FD');T(g.titel,L+9,y+3.4,passt(g.titel,BR-12,8.5,1),{b:1});y+=h}
   g.pos.forEach(p=>{const x=D.p[p.id],t=p.text+(p.wert?':  '+((x?.w||'').trim()||'________')+(p.einheit?' '+p.einheit:''):''),z=um_(t,cB-2,8.3),q=x?.n?.trim()?um_(x.n.trim(),cM-2,7.8):[],hh=h+(Math.max(z.length,q.length,1)-1)*3.4;if(y+hh>U)neu();
    K(L,y,8,hh);T(nr.get(p.id),L+4,y+3.4,8,{a:'center'});K(L+8,y,cB,hh);T(z,L+9,y+3.4,8.3);K(xS,y,cS,hh);T(p.stk,xS+cS/2,y+3.4,8,{a:'center'});
    OP.forEach((o,i)=>{const mx=xO+(i+.5)*cO,an=x?.o?.includes(o);if(!an&&!p.opt.includes(o)){d.setFillColor(236,237,240);d.rect(xO+i*cO,y,cO,hh,'FD');return}
     K(xO+i*cO,y,cO,hh);T(o,mx,y+3.4,8,{b:1,a:'center',f:an?[0,0,0]:GR});if(an){d.setLineWidth(.4);d.circle(mx,y+2.4,2);d.setLineWidth(.2)}});
    K(xM,y,cM,hh);if(q.length)T(q,xM+1,y+3.4,7.8);y+=hh})})});
 // Bemerkungen und Unterschriften
 const zl=v.blaetter.flatMap(b=>D.bl?.[b.id]?.trim()?um_((v.blaetter.length>1?b.titel+': ':'')+D.bl[b.id].trim(),BR-4,8.5):[]);
 if(y+14>U)kopf(false);let t0=y;T('Bemerkungen / Ergänzungen',L+2,y+5,9,{b:1});y+=10;
 zl.forEach(s=>{if(y>U-2){K(L,t0,BR,y-t0-2);kopf(false);t0=y;y+=5}T(s,L+2,y,8.5);y+=4.2});y=zl.length?y:t0+14;K(L,t0,BR,y-t0);
 if(y+26>U)kopf(false);const hb=BR/2,un=(x,t,s,u)=>{K(x,y,hb,26);T(t,x+2,y+5,9,{b:1});if(s){const i=d.getImageProperties(s),m=Math.min((hb-10)/i.width,14/i.height);d.addImage(s,'PNG',x+4,y+6,i.width*m,i.height*m)}d.line(x+4,y+20.5,x+hb-4,y+20.5);T(u,x+4,y+24,8)};
 un(L,'Unterschrift Wartungsmonteur',D.sig,D.leer?'':D.monteur+', '+de(D.datum));un(L+hb,'Unterschrift Anlagenbetreiber',D.sig2,D.nanw?'nicht anwesend':'');
 const n=d.getNumberOfPages();for(let i=1;i<=n;i++){d.setPage(i);T('Seite '+i+' von '+n,RE,291,7.5,{a:'right',f:[110,110,110]})}
 return d;
}
async function zeigePdf(w){
 const data=(await pdfBauen(w)).output('blob'),filename=dateiname(w);
 if(window.WART_SPEICHERN)return window.WART_SPEICHERN(filename,data);
 const datei=new File([data],filename,{type:'application/pdf'});
 if(matchMedia('(pointer:coarse)').matches&&navigator.canShare?.({files:[datei]})){try{await navigator.share({files:[datei]});return}catch(e){if(e.name==='AbortError')return}}
 const a=document.createElement('a');a.href=URL.createObjectURL(data);a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),6e4);
}

window.WART={route,sperren,sync,laden:()=>laden().catch(e=>console.log(e)),test:{misch,unterschiede,pdfBauen}};
}
