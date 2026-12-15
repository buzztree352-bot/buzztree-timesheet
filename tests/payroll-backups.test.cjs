/* Consequential backup replacement regressions. All records are synthetic.
   The real backup scripts run in a VM with an inert DOM; Firestore is a staged
   transaction fake. No user browser, account, payroll or network is used.
   The DOM tests cover control behavior and text, not visual browser rendering.
   Run: node --test tests/payroll-backups.test.cjs */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const DOCS=path.join(__dirname,'../docs');

/* Deliberately small DOM model: it only handles standard element operations
   used by these scripts, preserving native disabled/hidden/select semantics. */
class Element {
 constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.parentNode=null;this.attributes={};this.listeners={};this._text='';this._value=null;this.disabled=false;this.hidden=false;this.checked=false;this.open=false}
 set textContent(value){this._text=String(value);this.children.forEach(c=>c.parentNode=null);this.children=[]}
 get textContent(){return this._text+this.children.map(c=>c.textContent).join('')}
 set value(value){this._value=String(value)}
 get value(){return this._value===null?(this.tagName==='SELECT'?(this.children[0]?.value||''):''):this._value}
 appendChild(child){if(typeof child==='string'){const text=new Element('#text');text.textContent=child;child=text}child.remove();child.parentNode=this;this.children.push(child);return child}
 append(...children){children.forEach(c=>this.appendChild(c))}
 replaceChildren(...children){this.textContent='';this.append(...children)}
 remove(){if(this.parentNode){const list=this.parentNode.children;list.splice(list.indexOf(this),1);this.parentNode=null}}
 setAttribute(key,value){this.attributes[key]=String(value);if(['id','type','class'].includes(key))this[key==='class'?'className':key]=String(value)}
 addEventListener(type,listener){(this.listeners[type]??=[]).push(listener)}
 close(){this.open=false;(this.listeners.close||[]).forEach(fn=>fn());if(this.onclose)this.onclose()}
 showModal(){this.open=true}
 async click(){if(!this.disabled&&this.onclick)await this.onclick()}
}
const walk=root=>[root,...root.children.flatMap(walk)];
function matches(element,selector){
 const id=selector.match(/^#([\w-]+)$/);if(id)return element.id===id[1];
 const attr=selector.match(/^([\w-]+)\[([\w-]+)="([^"]*)"\]$/);if(attr)return element.tagName===attr[1].toUpperCase()&&element[attr[2]]===attr[3];
 return element.tagName===selector.toUpperCase();
}
function query(root,selector){
 const parts=selector.split(/\s+/);let found=[root];
 for(const part of parts)found=[...new Set(found.flatMap(n=>walk(n).slice(1).filter(e=>matches(e,part))))];
 return found;
}
function hidden(element){for(let n=element;n;n=n.parentNode)if(n.hidden||(n.tagName==='DIALOG'&&!n.open))return true;return false}
class Locator {
 constructor(resolve){this.resolve=resolve}
 one(){const items=this.resolve();assert.equal(items.length,1,'expected one matching control');return items[0]}
 async count(){return this.resolve().length}
 async textContent(){return this.one().textContent}
 async allTextContents(){return this.resolve().map(e=>e.textContent)}
 async inputValue(){return this.one().value}
 async isDisabled(){return !!this.one().disabled}
 async isEnabled(){return !this.one().disabled}
 async fill(value){const e=this.one();e.value=value;if(e.oninput)await e.oninput()}
 async check(){const e=this.one();e.checked=true;if(e.onchange)await e.onchange()}
 async selectOption(value){const e=this.one();e.value=value;if(e.onchange)await e.onchange()}
 async click(){await this.one().click()}
}
class Page {
 constructor(){
  const body=new Element('body');
  const document={body,createElement:tag=>new Element(tag),createTextNode:value=>{const e=new Element('#text');e.textContent=value;return e},getElementById:id=>walk(body).find(e=>e.id===id)||null};
  for(const [tag,id] of [['input','jfile'],['div','appNotice']]){const el=document.createElement(tag);el.id=id;body.appendChild(el)}
  this.document=document;this.confirmHandler=null;
  const environment={document,navigator:{onLine:true},console,setTimeout,clearTimeout,Blob,URL,
   Option:function(text,value){const option=new Element('option');option.textContent=text;option.value=value;return option},
   File:class {constructor(parts,name){this.source=parts.join('');this.name=name;this.size=Buffer.byteLength(this.source)}async text(){return this.source}},
   confirm:()=>{let accepted=false;const handler=this.confirmHandler;this.confirmHandler=null;if(handler)handler({accept(){accepted=true},dismiss(){accepted=false}});return accepted}};
  environment.window=environment;this.context=vm.createContext(environment);
 }
 async addScriptTag({content}){vm.runInContext(content,this.context)}
 async evaluate(fn,arg){this.context.__testArgument=arg;const result=await vm.runInContext('('+fn.toString()+')(__testArgument)',this.context);return result===undefined?undefined:JSON.parse(JSON.stringify(result))}
 locator(selector){return new Locator(()=>query(this.document.body,selector))}
 getByRole(role,{name}){return new Locator(()=>walk(this.document.body).filter(e=>e.tagName===role.toUpperCase()&&!hidden(e)&&(name instanceof RegExp?name.test(e.textContent):e.textContent===name)))}
 once(event,fn){assert.equal(event,'dialog');this.confirmHandler=fn}
 async waitForFunction(fn){assert.ok(await this.evaluate(fn),'expected the awaited operation to finish')}
}

function fixtureData(){
 const period={id:'dec-fixture',label:'December fixture',start:'2026-12-14',end:'2026-12-16',payday:'2026-12-18',days:[
  {d:'2026-12-14',def:'W',lock:false,why:''},{d:'2026-12-15',def:'W',lock:false,why:''},{d:'2026-12-16',def:'PH',lock:false,why:'Synthetic holiday'}]};
 const roster={emps:[{c:'TEST001',n:'Synthetic One',t:'Test team'},{c:'TEST002',n:'Synthetic Two',t:'Test team'}],standby:[{c:'TEST002',r:10}]};
 const state={_ts:100,TEST001:{d:{'2026-12-14':'W','2026-12-15':'A'},h:{'2026-12-15':'3'},o15:{'2026-12-14':'1'},done:true,reviewKey:'old-review',note:'Current source'},
  TEST002:{d:{'2026-12-14':'W'},done:true,reviewKey:'old-review-two'},_sig:{TEST001:{fid:'current-signature-ref',at:'2026-12-14T09:00:00Z'}},
  _ded:{TEST001:{l:'12',w:'Synthetic agreement'}},_sb:{TEST002:{d:'1'}},_log:[{c:'TEST001',f:'DAY',n:'W'}]};
 const incoming=JSON.parse(JSON.stringify(state));incoming._ts=80;incoming.TEST001.d['2026-12-15']='S';incoming.TEST001.h['2026-12-15']='4';
 incoming.TEST001.o15['2026-12-14']='2';incoming.TEST001.note='Checked paper source';incoming.TEST002.done=false;
 incoming._sig={TEST002:{fid:'chosen-signature-ref',at:'2026-12-15T09:00:00Z'}};
 return{period,roster,state,backup:{period,state:incoming,_ts:80}};
}

async function fixture(t){
 const page=new Page();
 await page.addScriptTag({content:`
 var __fixture=${JSON.stringify(fixtureData())};
 var __copy=x=>JSON.parse(JSON.stringify(x));
 var PERIOD=__copy(__fixture.period),RUNID=PERIOD.id,runGeneration=4,fbUser={uid:'synthetic-user',email:'office@example.invalid'};
 var DATA=Object.assign(__copy(__fixture.roster),{days:PERIOD.days}),st=__copy(__fixture.state),__backup=__copy(__fixture.backup);
 var SIGNMODE=false,rosterLoaded=true,runReady=true,cloudConflict=false,cloudHydrated=true,cloudPending=false,cloudWriting=false,remoteStamp=100;
 var lastSnap=JSON.stringify(st),undoStack=['old undo'],redoStack=['old redo'],deferredCloudRefresh=null;
 var __db={'runs/dec-fixture':{_ts:100,state:__copy(st),by:'office@example.invalid'},'runs/_periods':{active:RUNID,list:[__copy(PERIOD)]},'roster/dec-fixture':__copy(__fixture.roster)};
 var __commits=[],__attempts=[],__effects=[],__transactions=0,__afterGet=null,__beforeCommit=null,__afterCommit=null,__retry=null,__failCommit=false;
 var FB={collection:col=>({doc:id=>({path:col+'/'+id})}),runTransaction:async callback=>{
  __transactions++;
  for(var attempt=0;attempt<2;attempt++){
   var staged=[],operations=[];__attempts.push(operations);
   var tx={get:async ref=>{
    if(staged.length)throw Error('Firestore reads must precede writes');
    operations.push({op:'get',path:ref.path});var v=__db[ref.path];var snapshot={exists:v!==undefined,data:()=>__copy(v)};
    if(__afterGet)await __afterGet(ref.path);return snapshot;
   },set:(ref,value)=>{operations.push({op:'set',path:ref.path});staged.push({path:ref.path,value:__copy(value)})}};
   var result=await callback(tx);
   if(__retry){var retry=__retry;__retry=null;await retry();continue}
   if(__beforeCommit)await __beforeCommit(__copy(staged));
   if(__failCommit)throw Error('Synthetic commit denied');
   staged.forEach(write=>{__db[write.path]=__copy(write.value)});__commits.push(__copy(staged));
   if(__afterCommit)await __afterCommit();return result;
  }
  throw Error('Synthetic retry limit');
 }};
 function periodMeta(){return __copy(PERIOD)}
 function dmy(s){return s}
 function ffile(message,ok){__effects.push({op:'notice',message,ok});document.getElementById('appNotice').textContent=message}
 function cloudStatus(message,tone){__effects.push({op:'cloudStatus',message,tone})}
 function persistDevice(){__effects.push({op:'persistDevice',state:__copy(st)});return true}
 function markCloudBase(stamp){__effects.push({op:'markCloudBase',stamp})}
 function queueWrite(){__effects.push({op:'queueWrite'})}
 function snapUI(){__effects.push({op:'snapUI'})}
 function renderTabs(){__effects.push({op:'renderTabs'})}
 function renderList(){__effects.push({op:'renderList'})}
 window.EmploymentReview={reset(){__effects.push({op:'employmentReset'})}};
 function __token(){return{run:RUNID,generation:runGeneration,user:fbUser,state:JSON.stringify(st)}}
 var __previewToken=__token();
 async function __restore(){try{await PayrollBackups.restoreChoice(BackupCore.inspect(__backup).choices[0],'synthetic-backup.json',__previewToken,'Checked synthetic paper timesheet');return{ok:true}}
  catch(e){return{ok:false,message:e.message}}}
 `});
 for(const file of ['backup-core.js','payroll-backups.js'])await page.addScriptTag({content:fs.readFileSync(path.join(DOCS,file),'utf8')});
 return page;
}
async function inspect(page){await page.evaluate(()=>PayrollBackups.inspectFile(new File([JSON.stringify(__backup)],'synthetic-backup.json',{type:'application/json'})))}
const restoreButton=page=>page.getByRole('button',{name:/^Restore checked entries/});
const values=page=>page.evaluate(()=>({state:__copy(st),period:__copy(PERIOD),roster:{emps:__copy(DATA.emps),standby:__copy(DATA.standby)},db:__copy(__db),commits:__copy(__commits),transactions:__transactions,effects:__copy(__effects),remoteStamp,cloudWriting,cloudPending,cloudConflict}));
function noCommittedChanges(before,after){
 assert.deepEqual(after.db,before.db,'shared documents changed');assert.deepEqual(after.state,before.state,'working entries changed');
 assert.deepEqual(after.roster,before.roster,'crew list changed');assert.deepEqual(after.period,before.period,'payroll dates changed');assert.equal(after.commits.length,0);
 assert.equal(after.effects.some(e=>['persistDevice','queueWrite','markCloudBase'].includes(e.op)),false,'a file or device write was queued');
}

test('linked autosave inspection is read-only; acknowledgement, reason and final confirmation are all required',async t=>{
 const page=await fixture(t),before=await values(page);await inspect(page);
 noCommittedChanges(before,await values(page));assert.equal((await values(page)).transactions,0);
 assert.match(await page.locator('#backupPreview').textContent(),/Linked autosave copy/);
 assert.equal(await restoreButton(page).isDisabled(),true);
 await page.locator('#backupRestoreReason').fill('Checked the synthetic paper source');assert.equal(await restoreButton(page).isDisabled(),true);
 await page.locator('#backupPreview input[type="checkbox"]').check();assert.equal(await restoreButton(page).isEnabled(),true);
 page.once('dialog',d=>d.dismiss());await restoreButton(page).click();noCommittedChanges(before,await values(page));assert.equal((await values(page)).transactions,0);
 page.once('dialog',d=>d.accept());await restoreButton(page).click();await page.waitForFunction(()=>__commits.length===1);
 const after=await values(page);assert.equal(after.commits[0].length,2);assert.equal(after.state.TEST001.note,'Checked paper source');
 assert.equal(after.state.state,undefined,'autosave wrapper became an employee');assert.equal(after.state.period,undefined);
});

test('a different payroll run is inspectable but cannot be restored, including through the restore function',async t=>{
 const page=await fixture(t);await page.evaluate(()=>{__backup.period.id='nov-fixture';__backup.period.label='November fixture'});
 const before=await values(page);await inspect(page);assert.match(await page.locator('#backupPreview').textContent(),/belongs to nov-fixture/);
 assert.equal(await restoreButton(page).count(),0,'ineligible restore must not be an accessible action');
 const result=await page.evaluate(()=>__restore());assert.equal(result.ok,false);assert.match(result.message,/belongs to nov-fixture/);noCommittedChanges(before,await values(page));
});

test('a device/cloud recovery file never selects the newer copy automatically or writes while comparing',async t=>{
 const page=await fixture(t);await page.evaluate(()=>{__backup={period:PERIOD,device:__backup.state,cloud:{_ts:100,state:__copy(st)}}});
 const before=await values(page);await inspect(page);assert.equal(await page.locator('#backupChoice').inputValue(),'');
 assert.match(await page.locator('#backupPreview').textContent(),/Select Device or Cloud/);noCommittedChanges(before,await values(page));
 await page.locator('#backupChoice').selectOption('device');assert.match(await page.locator('#backupPreview').textContent(),/Device recovery copy/);
 noCommittedChanges(before,await values(page));assert.equal(await restoreButton(page).isDisabled(),true);
 await page.locator('#backupChoice').selectOption('cloud');assert.match(await page.locator('#backupPreview').textContent(),/contents match/);noCommittedChanges(before,await values(page));
});

test('comparison exposes actual changed attendance, partial hours and overtime values',async t=>{
 const page=await fixture(t);await inspect(page);const detail=await page.locator('#backupPreview pre').allTextContents();const text=detail.join('\n');
 assert.match(text,/2026-12-15[^\n]*A[^\n]*→[^\n]*S/,'attendance difference must show old and new codes');
 assert.match(text,/2026-12-15[^\n]*3[^\n]*→[^\n]*4/,'partial-hour difference must show old and new hours');
 assert.match(text,/2026-12-14[^\n]*1[^\n]*→[^\n]*2/,'overtime difference must show old and new hours');
 assert.doesNotMatch(text,/null → null/);
});

test('comparison shows crew override effects and receipt removal before replacement',async t=>{
 const page=await fixture(t);await page.evaluate(()=>{st._emp={TEST001:{hide:true,why:'Synthetic leaver'}};__backup.state._emp={TEST001:{hide:false,why:'Older crew edit'}}});
 const before=await values(page);await inspect(page);const text=(await page.locator('#backupPreview pre').allTextContents()).join('\n');
 assert.match(text,/TEST001[^\n]*"hide":true[^\n]*→[^\n]*"hide":false/,'hidden-employee change must be explicit');
 assert.match(text,/TEST001[^\n]*current-signature-ref[^\n]*→[^\n]*null/,'a receipt absent from the chosen copy must be visible');
 noCommittedChanges(before,await values(page));
});

test('legacy note-only employee entries gain an empty attendance map without inventing attendance',async t=>{
 const page=await fixture(t);const result=await page.evaluate(()=>{
  const input=__copy(__backup);input.state.TEST001={note:'Legacy partial entry',done:true};
  try{return{accepted:true,state:BackupCore.inspect(input).choices[0].state}}catch(e){return{accepted:false,message:e.message}}
 });
 assert.equal(result.accepted,true,'a supported legacy partial entry should remain inspectable');
 assert.deepEqual(result.state.TEST001.d,{},'a missing attendance map must become empty, never default to worked days');
 assert.equal(result.state.TEST001.note,'Legacy partial entry');
});

test('malformed in-run crew overrides are rejected before a replacement can become available',async t=>{
 const page=await fixture(t);const results=await page.evaluate(()=>['not-a-map',[],{TEST999:null},{TEST001:{hide:'false'}},{TEST999:{added:'yes'}}].map(value=>{
  const input=__copy(__backup);input.state._emp=value;
  try{BackupCore.inspect(input);return{rejected:false,value}}catch(e){return{rejected:true,message:e.message}}
 }));
 results.forEach(result=>assert.equal(result.rejected,true,'accepted malformed crew override: '+JSON.stringify(result.value)));
 assert.equal((await values(page)).commits.length,0);
});

test('successful replacement atomically retains the previous run and signatures and clears attendance review',async t=>{
 const page=await fixture(t),before=await values(page);
 await page.evaluate(()=>{__beforeCommit=staged=>{window.__beforeAtomic={db:__copy(__db),staged,state:__copy(st)}}});
 assert.deepEqual(await page.evaluate(()=>__restore()),{ok:true});const after=await values(page),atomic=await page.evaluate(()=>__beforeAtomic);
 assert.deepEqual(atomic.db,before.db,'transaction writes leaked before commit');assert.deepEqual(atomic.state,before.state);
 assert.equal(after.commits.length,1);const commit=after.commits[0],recovery=commit.find(w=>w.value.kind==='before-backup-restore'),replacement=commit.find(w=>w.path==='runs/dec-fixture');
 assert.ok(recovery,'missing recovery record');assert.ok(replacement,'missing replacement');assert.equal(commit.length,2);
 assert.deepEqual(recovery.value.state,before.state);assert.deepEqual(recovery.value.roster,before.roster);assert.deepEqual(recovery.value.period,before.period);
 assert.equal(recovery.value.state._sig.TEST001.fid,'current-signature-ref');assert.equal(after.state._sig.TEST002.fid,'chosen-signature-ref');
 assert.deepEqual(after.state._sig,replacement.value.state._sig,'chosen signatures must survive invalidation');
 for(const code of ['TEST001','TEST002']){assert.equal(after.state[code].done,false);assert.equal(after.state[code].reviewKey,undefined)}
 assert.deepEqual(after.roster,before.roster);assert.deepEqual(after.period,before.period);
 assert.ok(after.state._ts>100);assert.equal(after.remoteStamp,after.state._ts);assert.equal(after.cloudWriting,false);assert.equal(after.cloudPending,false);
 assert.equal(after.state._backupRestore.recovery,recovery.path.slice('runs/'.length));assert.equal(after.state._log.at(-1).f,'BACKUP-RESTORE');
 assert.deepEqual(await page.evaluate(()=>({undo:undoStack,redo:redoStack,lastSnap})),{undo:[],redo:[],lastSnap:JSON.stringify(after.state)});
 assert.ok(after.effects.some(e=>e.op==='employmentReset'));
 const operations=await page.evaluate(()=>__attempts[0]);assert.deepEqual(operations.slice(0,3).map(x=>x.op),['get','get','get']);assert.deepEqual(operations.slice(3).map(x=>x.op),['set','set']);
});

test('failed atomic commit writes neither recovery nor replacement and retains the device copy',async t=>{
 const page=await fixture(t);await page.evaluate(()=>__failCommit=true);const before=await values(page);
 const result=await page.evaluate(()=>__restore());assert.equal(result.ok,false);assert.match(result.message,/commit denied/);
 const after=await values(page);noCommittedChanges(before,after);assert.equal(after.cloudWriting,false);
});

test('a local edit made after the preview invalidates restoration before a transaction starts',async t=>{
 const page=await fixture(t);await page.evaluate(()=>st.TEST001.note='Later local edit without a saved timestamp');const before=await values(page);
 const result=await page.evaluate(()=>__restore());assert.equal(result.ok,false);assert.match(result.message,/open run changed/i);noCommittedChanges(before,await values(page));assert.equal((await values(page)).transactions,0);
});

test('run, session and account changes invalidate the preview token',async t=>{
 for(const kind of ['run','generation','account']){
  const page=await fixture(t);await page.evaluate(kind=>{if(kind==='run')RUNID='other-fixture';if(kind==='generation')runGeneration++;if(kind==='account')fbUser={uid:'other-user',email:'other@example.invalid'}},kind);
  const before=await values(page),result=await page.evaluate(()=>__restore());assert.equal(result.ok,false,kind);assert.match(result.message,/open run changed/i);noCommittedChanges(before,await values(page));
 }
});

test('a newer server version cannot be overwritten by a stale device snapshot',async t=>{
 const page=await fixture(t);await page.evaluate(()=>{__db['runs/dec-fixture']._ts=101;__db['runs/dec-fixture'].state.TEST001.note='Concurrent office correction'});
 const before=await values(page),result=await page.evaluate(()=>__restore());assert.equal(result.ok,false);assert.match(result.message,/Another device changed/);noCommittedChanges(before,await values(page));
});

test('changed or removed server run dates invalidate restoration without touching the run registry',async t=>{
 for(const change of ['payday','day-definition','remove']){
  const page=await fixture(t);await page.evaluate(change=>{const registry=__db['runs/_periods'];if(change==='payday')registry.list[0].payday='2026-12-19';if(change==='day-definition')registry.list[0].days[1].def='NW';if(change==='remove')registry.list=[]},change);
  const before=await values(page),result=await page.evaluate(()=>__restore());assert.equal(result.ok,false,change);assert.match(result.message,/payroll dates changed/);noCommittedChanges(before,await values(page));
 }
});

test('changed server crew or standby details invalidate restoration, while reference roster never replaces the crew',async t=>{
 for(const change of ['employee','standby']){
  const page=await fixture(t);await page.evaluate(change=>{if(change==='employee')__db['roster/dec-fixture'].emps[0].n='Corrected employee';else __db['roster/dec-fixture'].standby[0].r=20},change);
  const before=await values(page),result=await page.evaluate(()=>__restore());assert.equal(result.ok,false,change);assert.match(result.message,/crew list changed/);noCommittedChanges(before,await values(page));
 }
 const page=await fixture(t);await page.evaluate(()=>__backup.roster={emps:[{c:'REFERENCE_ONLY',n:'Old reference',t:'Old team'}],standby:[]});const before=await values(page);
 assert.deepEqual(await page.evaluate(()=>__restore()),{ok:true});assert.deepEqual((await values(page)).roster,before.roster);assert.deepEqual((await values(page)).db['roster/dec-fixture'],before.db['roster/dec-fixture']);
});

test('a local edit during transaction reads is preserved and aborts both writes',async t=>{
 const page=await fixture(t);await page.evaluate(()=>{__afterGet=path=>{if(path==='roster/dec-fixture')st.TEST001.note='Edit while reads are pending'}});
 const originalDb=(await values(page)).db,result=await page.evaluate(()=>__restore()),after=await values(page);
 assert.equal(result.ok,false);assert.match(result.message,/run changed while restoring/i);assert.equal(after.state.TEST001.note,'Edit while reads are pending');assert.deepEqual(after.db,originalDb);assert.equal(after.commits.length,0);
});

test('Firestore transaction retry rechecks the server version and leaves no orphan recovery document',async t=>{
 const page=await fixture(t);await page.evaluate(()=>{__retry=()=>{__db['runs/dec-fixture']._ts=101;__db['runs/dec-fixture'].state.TEST001.note='Change causing transaction retry'}});
 const before=(await values(page)).state,result=await page.evaluate(()=>__restore()),after=await values(page);
 assert.equal(result.ok,false);assert.match(result.message,/Another device changed/);assert.deepEqual(after.state,before);assert.equal(after.commits.length,0);
 assert.equal(Object.keys(after.db).some(k=>k.startsWith('runs/recovery-')),false);assert.equal(after.db['runs/dec-fixture'].state.TEST001.note,'Change causing transaction retry');
 assert.equal(await page.evaluate(()=>__attempts.length),2);
});

test('restoration is blocked for signing links, offline copies, conflicts and unsaved local work',async t=>{
 for(const condition of ['signing','offline','conflict','pending','writing','unhydrated','unready','signed-out']){
  const page=await fixture(t);await page.evaluate(condition=>{
   if(condition==='signing')SIGNMODE=true;if(condition==='offline')Object.defineProperty(navigator,'onLine',{value:false,configurable:true});
   if(condition==='conflict')cloudConflict=true;if(condition==='pending')cloudPending=true;if(condition==='writing')cloudWriting=true;
   if(condition==='unhydrated')cloudHydrated=false;if(condition==='unready')runReady=false;if(condition==='signed-out')fbUser=null;
  },condition);
  const before=await values(page),result=await page.evaluate(()=>__restore());assert.equal(result.ok,false,condition);noCommittedChanges(before,await values(page));assert.equal((await values(page)).transactions,0,condition);
 }
});

test('timestamp-only differences never enable an unnecessary restore',async t=>{
 const page=await fixture(t);await page.evaluate(()=>{__backup.state=__copy(st);__backup.state._ts=99;__backup._ts=99});const before=await values(page);
 await inspect(page);assert.match(await page.locator('#backupPreview').textContent(),/contents match/);assert.equal(await restoreButton(page).count(),0);noCommittedChanges(before,await values(page));
});

test('a completed old-run restore cannot replace the new run after a session change during commit',async t=>{
 const page=await fixture(t);await page.evaluate(()=>{__afterCommit=()=>{runGeneration++;RUNID='new-fixture';st={_ts:500,NEW001:{d:{},note:'New run'}}}});
 await page.evaluate(()=>__restore());const after=await values(page);assert.equal(after.state.NEW001.note,'New run');assert.equal(after.state.TEST001,undefined);
 assert.equal(after.commits.length,1,'old run still has its committed replacement and recovery');assert.equal(after.effects.some(e=>e.op==='persistDevice'),false,'old entries leaked into new run device storage');
});

test('a local edit made while the restore commit resolves is not silently overwritten',async t=>{
 const page=await fixture(t);await page.evaluate(()=>{__afterCommit=()=>{st.TEST001.note='New local edit during commit';st._ts=Date.now()+1000;cloudPending=true}});
 await page.evaluate(()=>__restore());const after=await values(page);
 assert.equal(after.state.TEST001.note,'New local edit during commit','restore overwrote a local edit that was never part of its comparison');
 assert.ok(after.cloudPending||after.cloudConflict,'the surviving local copy must remain explicitly unsynced');
 assert.equal(after.commits.length,1,'the already committed restore must remain recoverable');
});

test('optional unset form fields do not break backup download or comparison',async t=>{
 const page=await fixture(t);
 const result=await page.evaluate(()=>{
  st._emp={TEST001:{n:'Synthetic name',hide:undefined,why:undefined}};
  const backup=PayrollBackups.snapshot('download');
  const choice=BackupCore.inspect(backup).choices[0],host=document.createElement('section');
  const diff=PayrollBackups.renderComparison(host,st,choice.state,'Open run','Backup');
  return {match:diff.sameContent,name:backup.state._emp.TEST001.n,hasUndefined:Object.hasOwn(backup.state._emp.TEST001,'hide'),sourceUnchanged:Object.hasOwn(st._emp.TEST001,'hide')};
 });
 assert.equal(result.match,true);assert.equal(result.name,'Synthetic name');assert.equal(result.hasUndefined,false);assert.equal(result.sourceUnchanged,true);
});
