/* Real run-selection and registry code, synthetic payroll only. No Firebase/network access. */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(__dirname+'/../docs/index.html','utf8');
const source=html.slice(html.indexOf('/* ================= RUN / MONTH CONFIG'),html.indexOf('/* ================= end run config ================= */'));
const copy=x=>JSON.parse(JSON.stringify(x));
function period(id,start,end,payday,label){
 const days=[];for(let t=Date.parse(start+'T12:00:00Z');t<=Date.parse(end+'T12:00:00Z');t+=864e5){
  const d=new Date(t),sunday=d.getUTCDay()===0;
  days.push({d:d.toISOString().slice(0,10),w:['Su','Mo','Tu','We','Th','Fr','Sa'][d.getUTCDay()],lbl:String(d.getUTCDate()),def:sunday?'SUN':'W',lock:sunday,why:sunday?'Sunday':''});
 }
 return{id,label:label||id,start,end,payday,days};
}
const NOV=period('nov-2026','2026-10-26','2026-11-18','2026-11-19','November 2026');
const DEC=period('dec-2026','2026-11-19','2026-12-15','2026-12-18','December 2026');
const JAN=period('jan-2027','2026-12-16','2027-01-20','2027-01-22','January 2027');

function harness({list=[NOV,DEC],live='nov-2026',sign=false,now='2026-12-15T07:00:00Z'}={}){
 const docs=new Map(),writes=[],cache=new Map(),messages=[],nodes={};
 docs.set('runs/_periods',{list:copy(list),marker:'preserve registry metadata'});
 if(live)docs.set('runs/_current',{run:live});
 for(const p of list)docs.set('roster/'+p.id,{emps:[{c:'TEST01',n:'Synthetic employee',t:'Test team'}],standby:[]});
 let failCommit=false;
 const db={collection:col=>({doc:id=>({col,id,get:async()=>snapshot({col,id})})}),runTransaction:async fn=>{
  const staged=[];
  const result=await fn({get:async ref=>snapshot(ref),set:(ref,value)=>staged.push({path:ref.col+'/'+ref.id,value:copy(value)})});
  if(failCommit)throw new Error('Simulated unavailable transaction');
  for(const write of staged){docs.set(write.path,write.value);writes.push(write)}return result;
 }};
 function snapshot(ref){const value=docs.get(ref.col+'/'+ref.id);return{exists:value!==undefined,data:()=>copy(value)}}
 class Clock extends Date{constructor(...args){super(...(args.length?args:[now]))}static now(){return Date.parse(now)}}
 const ctx=vm.createContext({console,Date:Clock,Intl,JSON,Promise,Error,Set,Math,Number,String,Object,Array,
  document:{title:'',hidden:false,querySelector:()=>null,addEventListener(){},getElementById:id=>nodes[id]||(nodes[id]={textContent:'',dataset:{},style:{},hidden:true})},
  window:{},DATA:{emps:[],standby:[],days:[]},FB:db,fbUser:{email:'office@example.invalid',uid:'office'},SIGNMODE:sign,
  RUNID:'nov-2026',KEY:'buzz-nov-2026-ts-v1',st:{},cur:'__OVERVIEW__',fh:null,lastSnap:null,
  cloudPending:false,cloudWriting:false,cloudConflict:false,runGeneration:0,rosterLoading:false,rosterError:'',undoStack:[],redoStack:[],
  localStorage:{getItem:key=>cache.get(key)||null,setItem:(key,value)=>cache.set(key,value)},
  renderTabs(){},renderList(){},snapUI(){},reconnect(){},fileStatus(){},statusText(){},cloudStatus(){},
  ffile:(text,ok)=>messages.push({text,ok}),withLoadTimeout:promise=>promise,
  runLoadFailed:error=>{ctx.rosterError=error.message;ctx.rosterLoading=false},
  stopRunSession:()=>{ctx.runGeneration++;ctx.rosterLoading=false},loadRoster:async()=>{},
 });
 vm.runInContext(source,ctx);const run=code=>vm.runInContext(code,ctx);
 return {ctx,docs,writes,nodes,messages,run,failCommit:()=>{failCommit=true}};
}

test('office login opens the saved current month without moving the crew signing run',async()=>{
 const h=harness();await h.run('loadPeriod()');
 assert.equal(h.run('PERIOD.id'),'dec-2026');assert.equal(h.run('runViewState().live'),'nov-2026');
 assert.equal(h.docs.get('runs/_current').run,'nov-2026');assert.equal(h.writes.length,0);
});
test('sign-only login follows the explicitly chosen run even in another calendar month',async()=>{
 const h=harness({sign:true});await h.run('loadPeriod()');
 assert.equal(h.run('PERIOD.id'),'nov-2026');assert.equal(h.writes.length,0);
});
test('South African midnight selects January when the host is still in December',async()=>{
 const h=harness({list:[DEC,JAN],live:'dec-2026',now:'2026-12-31T22:05:00Z'});await h.run('loadPeriod()');
 assert.equal(h.run('saToday()'),'2027-01-01');assert.equal(h.run('PERIOD.id'),'jan-2027');assert.equal(h.writes.length,0);
});
test('a missing current-month run leaves November intact rather than relabelling it',async()=>{
 const h=harness({list:[NOV]});await h.run('loadPeriod()');
 assert.equal(h.run('PERIOD.label'),'November 2026');assert.equal(h.run('periodsInMonth(PERIODS,saToday()).length'),0);
 assert.equal(h.run('newRunSource(PERIODS,saToday()).id'),'nov-2026');assert.equal(h.run('addDays(PERIOD.end,1)'),'2026-11-19');assert.equal(h.writes.length,0);
});
test('office can open a saved current month with no signing pointer; signing cannot invent one',async()=>{
 const office=harness({live:null});await office.run('loadPeriod()');assert.equal(office.run('PERIOD.id'),'dec-2026');assert.equal(office.writes.length,0);
 const signing=harness({live:null,sign:true});await signing.run('loadPeriod()');assert.equal(signing.run('PERIOD'),null);assert.match(signing.ctx.rosterError,/No active payroll run/);assert.equal(signing.writes.length,0);
});
test('ambiguous current-month runs are not chosen arbitrarily',async()=>{
 const second={...copy(DEC),id:'extra-dec-2026'};
 const h=harness({list:[NOV,DEC,second]});await h.run('loadPeriod()');
 assert.equal(h.run('PERIOD.id'),'nov-2026');assert.equal(h.run('periodsInMonth(PERIODS,saToday()).length'),2);assert.equal(h.writes.length,0);
});
test('opening history is local to this tab and retry retains that selection',async()=>{
 const h=harness();await h.run('loadPeriod()');await h.run('openOfficeRun("nov-2026")');await h.run('loadPeriod()');
 assert.equal(h.run('PERIOD.id'),'nov-2026');assert.equal(h.docs.get('runs/_current').run,'nov-2026');assert.equal(h.writes.length,0);
});
test('pending, writing and conflicting entries all block a local run switch',async()=>{
 const h=harness();await h.run('loadPeriod()');
 for(const flag of ['cloudPending','cloudWriting','cloudConflict']){h.ctx[flag]=true;await assert.rejects(h.run('openOfficeRun("nov-2026")'),/Finish syncing/);h.ctx[flag]=false}
 assert.equal(h.run('PERIOD.id'),'dec-2026');assert.equal(h.writes.length,0);
});
test('creating a month writes registry and roster together while preserving earlier entries and signing',async()=>{
 const h=harness({list:[NOV]});await h.run('loadPeriod()');h.ctx.newPeriod=copy(DEC);
 const oldEntries={state:{_ts:100,TEST01:{d:{'2026-11-04':'PHW'}}},_ts:100};h.docs.set('runs/nov-2026',copy(oldEntries));
 await h.run('savePeriod(newPeriod,"nov-2026")');
 assert.deepEqual(h.writes.map(x=>x.path).sort(),['roster/dec-2026','runs/_periods']);
 assert.deepEqual(h.docs.get('runs/nov-2026'),oldEntries);assert.equal(h.docs.get('runs/_current').run,'nov-2026');
 assert.equal(h.docs.get('runs/_periods').marker,'preserve registry metadata');assert.equal(h.run('PERIOD.id'),'nov-2026');
 assert.equal(h.docs.get('roster/dec-2026').emps[0].c,'TEST01');
});
test('new-run creation merges against the latest registry and refuses a concurrent duplicate',async()=>{
 const h=harness({list:[NOV]});await h.run('loadPeriod()');h.ctx.newPeriod=copy(DEC);
 const october=period('oct-2026','2026-09-24','2026-10-24','2026-10-25');
 h.docs.set('runs/_periods',{list:[october,copy(NOV)]});await h.run('savePeriod(newPeriod,null)');
 assert.deepEqual(h.docs.get('runs/_periods').list.map(x=>x.id),['oct-2026','nov-2026','dec-2026']);
 const before=copy(h.docs.get('runs/_periods')),count=h.writes.length;
 await assert.rejects(h.run('savePeriod(newPeriod,null)'),/already exists/);assert.deepEqual(h.docs.get('runs/_periods'),before);assert.equal(h.writes.length,count);
});
test('failed transaction creates neither a partial roster nor a partial period',async()=>{
 const h=harness({list:[NOV]});await h.run('loadPeriod()');h.ctx.newPeriod=copy(DEC);h.failCommit();
 await assert.rejects(h.run('savePeriod(newPeriod,"nov-2026")'),/unavailable/);
 assert.equal(h.docs.has('roster/dec-2026'),false);assert.equal(h.docs.get('runs/_periods').list.length,1);assert.equal(h.writes.length,0);
});
test('new-run creation refuses orphaned payroll data instead of overwriting it',async()=>{
 const h=harness({list:[NOV]});await h.run('loadPeriod()');h.ctx.newPeriod=copy(DEC);h.docs.set('runs/dec-2026',{state:{TEST01:{note:'keep this'}}});
 await assert.rejects(h.run('savePeriod(newPeriod,null)'),/Saved data already exists/);assert.equal(h.writes.length,0);assert.equal(h.docs.get('runs/dec-2026').state.TEST01.note,'keep this');
});
test('an explicit signing change writes only the signing pointer',async()=>{
 const h=harness();await h.run('loadPeriod()');await h.run('openOfficeRun("nov-2026")');await h.run('setLiveSigningRun("dec-2026")');
 assert.deepEqual(h.writes.map(x=>x.path),['runs/_current']);assert.equal(h.docs.get('runs/_current').run,'dec-2026');assert.equal(h.run('PERIOD.id'),'nov-2026');
});
test('signing change refuses a stale pointer and an unprepared crew list',async()=>{
 const h=harness();await h.run('loadPeriod()');h.docs.set('runs/_current',{run:'another-run'});
 await assert.rejects(h.run('setLiveSigningRun("dec-2026")'),/changed on another device/);assert.equal(h.writes.length,0);
 h.docs.set('runs/_current',{run:'nov-2026'});h.docs.delete('roster/dec-2026');
 await assert.rejects(h.run('setLiveSigningRun("dec-2026")'),/Prepare this run's crew list/);assert.equal(h.writes.length,0);
});
test('missing and malformed saved calendars never fall back to the old August grid',async()=>{
 const malformed={...copy(DEC),days:[]},h=harness({list:[NOV,malformed]});await h.run('loadPeriod()');
 assert.equal(h.run('PERIOD'),null);assert.match(h.ctx.rosterError,/complete saved calendar/);assert.equal(h.writes.length,0);
 assert.throws(()=>h.run('validateSavedPeriod({id:"bad",label:"Bad",start:"2026-02-30",end:"2026-03-01",payday:"2026-03-02",days:[]})'),/incomplete dates/);
});
test('backup period metadata keeps fixed-day locks and public-holiday history',async()=>{
 const current=copy(DEC);current.days[0]={...current.days[0],def:'PH',lock:false,why:'Synthetic holiday',phPrevious:{def:'W',lock:true,why:'A deliberately fixed workday'}};
 const h=harness({list:[current],live:current.id});await h.run('loadPeriod()');
 const metadata=copy(h.run('periodMeta()'));assert.equal(metadata.days[0].lock,false);assert.deepEqual(metadata.days[0].phPrevious,current.days[0].phPrevious);
 assert.equal(metadata.days.find(d=>d.def==='SUN').lock,true);
});
