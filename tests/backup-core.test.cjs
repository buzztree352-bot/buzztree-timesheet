const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Core = require('../docs/backup-core.js');

const clone = value => JSON.parse(JSON.stringify(value));
function period() {
  return {id:'dec-2026',label:'December 2026',start:'2026-12-14',end:'2026-12-16',payday:'2026-12-18',days:[
    {d:'2026-12-14',w:'Mo',lbl:'14 Dec',def:'W',lock:false,why:''},
    {d:'2026-12-15',w:'Tu',lbl:'15 Dec',def:'W',lock:false,why:''},
    {d:'2026-12-16',w:'We',lbl:'16 Dec',def:'PH',lock:false,why:'Synthetic holiday'}
  ]};
}
function state() {
  return {_ts:1797321600000,
    T001:{d:{'2026-12-14':'W','2026-12-15':'S'},h:{},done:true,reviewKey:'synthetic',note:'Source A'},
    T002:{d:{'2026-12-14':'A'},h:{'2026-12-15':'3'},done:false,note:''},
    _ded:{T001:{l:'12.50',w:'Synthetic agreement'}},
    _sb:{T002:{d:'1',r:'10'}},
    _sig:{T001:{fid:'synthetic-file',at:'2026-12-15T08:00:00Z'}},
    _log:[{c:'T001',f:'DAY',o:'',n:'W'}],
    _custom:{nested:['retained',1,false]}
  };
}
function legacy() {return {...state(),_period:period()};}
function candidate() {return Core.inspect(legacy()).choices[0];}

test('downloaded legacy backups preserve entries, receipts and unknown metadata without mutating input',()=>{
  const input = {...legacy(),_export:{oldFileDescription:'not state'}};
  const original = clone(input), result = Core.inspect(input), item = result.choices[0];
  assert.equal(result.kind,'legacy'); assert.equal(result.requiresChoice,false); assert.equal(item.id,'backup');
  assert.deepEqual(item.state,state()); assert.deepEqual(item.period,period()); assert.deepEqual(input,original);
  assert.equal(item.state._period,undefined); assert.equal(item.state._export,undefined);
  item.state.T001.note='changed output'; assert.equal(input.T001.note,'Source A');
});

test('linked autosave unwraps state rather than creating period/state employee records',()=>{
  const result = Core.inspect({_ts:state()._ts,period:period(),state:state()});
  assert.equal(result.kind,'autosave'); assert.deepEqual(result.choices[0].state,state());
  assert.equal(result.choices[0].summary.employeeRecords,2);
  assert.equal(Core.assessRestore(result.choices[0],period()).ok,true);
});

test('versioned export round-trips state, reference roster and source metadata',()=>{
  const input = {period:period(),state:state(),roster:{emps:[{c:'T001',n:'Test One',t:'Synthetic team'}],standby:[]},
    source:{kind:'device',cloudConfirmed:false},exportedAt:'2026-12-15T09:00:00+02:00'};
  const original = clone(input), output = Core.makeBackup(input), result = Core.inspect(JSON.stringify(output));
  assert.equal(output.format,Core.FORMAT); assert.equal(output.version,Core.VERSION);
  assert.equal(output.exportedAt,'2026-12-15T07:00:00.000Z'); assert.equal(output.scope.completeApplicationBackup,false);
  assert.match(output.scope.excludes.join(' '),/signature images/); assert.match(output.scope.excludes.join(' '),/ledger/);
  assert.equal(result.kind,'versioned'); assert.deepEqual(result.choices[0].state,state());
  assert.deepEqual(result.choices[0].roster,input.roster); assert.deepEqual(result.choices[0].source,input.source);
  assert.deepEqual(input,original); assert.match(result.choices[0].warnings.join(' '),/reference material/);
  assert.equal(Core.assessRestore(result.choices[0],period()).ok,true);
});

test('sync recovery returns both copies with no selected winner, regardless of timestamps',()=>{
  const device=state(), cloud=state(); device.T001.note='device wording'; device._ts+=1000;
  cloud.T001.note='cloud wording';
  const result=Core.inspect({period:period(),device,cloud:{_ts:cloud._ts,state:cloud,by:'office@example.invalid',at:'2026-12-15T08:00:00Z'}});
  assert.equal(result.kind,'sync-recovery'); assert.equal(result.requiresChoice,true);
  assert.deepEqual(result.choices.map(x=>x.id),['device','cloud']);
  assert.equal(result.selected,undefined); assert.equal(result.choices[0].state.T001.note,'device wording');
  assert.equal(result.choices[1].state.T001.note,'cloud wording'); assert.equal(result.choices[1].source.by,'office@example.invalid');
  assert.match(result.warnings.join(' '),/newer timestamp does not prove/);
});

test('metadata-free legacy files can be inspected but cannot replace a payroll run',()=>{
  const item=Core.inspect(state()).choices[0], result=Core.assessRestore(item,period());
  assert.equal(item.period,null); assert.equal(result.ok,false); assert.match(result.errors.join(' '),/no payroll-period identity/);
});

test('incomplete or mixed wrapper formats and future versions are rejected',()=>{
  for(const input of [
    {period:period()}, {state:state()}, {period:period(),state:state(),_period:period()},
    {period:period(),state:state(),T001:{}}, {period:period(),device:state()},
    {period:period(),device:state(),cloud:state()},
    {period:period(),device:state(),cloud:{state:state()},state:state()},
    {format:'unrelated',version:1,period:period(),state:state(),exportedAt:'2026-12-15T08:00:00Z'},
    {format:Core.FORMAT,version:2,period:period(),state:state(),exportedAt:'2026-12-15T08:00:00Z'}
  ]) assert.throws(()=>Core.inspect(input));
  assert.throws(()=>Core.inspect({format:Core.FORMAT,version:1,period:period(),state:state()}),/timestamp/);
});

test('invalid JSON, lists and nested wrappers never pass as entries',()=>{
  assert.throws(()=>Core.inspect('{bad'),/valid JSON/);
  for(const input of [null,[],42,'[]']) assert.throws(()=>Core.inspect(input));
  for(const bad of [[],null,{state:state()},{period:period()},{T001:[]},{T001:'employee'},{T001:{d:[]}}]) {
    assert.throws(()=>Core.inspect({_ts:1,period:period(),state:bad}));
  }
  assert.equal(Core.inspect('\uFEFF'+JSON.stringify(legacy())).choices[0].summary.employeeRecords,2);
});

test('prototype keys are rejected even inside metadata and do not pollute objects',()=>{
  const poison = [
    '{"__proto__":{"polluted":true}}',
    '{"T001":{"constructor":{"prototype":{"polluted":true}}}}',
    '{"_custom":{"nested":{"prototype":{"polluted":true}}}}'
  ];
  poison.forEach(input=>assert.throws(()=>Core.inspect(input),/unsafe key/));
  assert.equal({}.polluted,undefined);
});

test('non-JSON inputs and invalid timestamp/state fields are rejected',()=>{
  const cycle={}; cycle.self=cycle;
  for(const input of [cycle,{T001:{note:undefined}},{_custom:new Date()},{_ts:NaN},{_ts:'123'},{T001:{done:'true'}},{_log:{}}]) {
    assert.throws(()=>Core.inspect(input));
  }
  assert.throws(()=>Core.inspect({T001:{d:{'2026-02-30':'W'}}}),/invalid attendance/);
  assert.throws(()=>Core.inspect({T001:{d:{'2026-12-15':'?'}}}),/invalid attendance/);
  assert.throws(()=>Core.inspect({T001:{h:{'2026-12-15':null}}}),/invalid hours/);
});

test('malformed known payroll metadata cannot crash run screens after restoration',()=>{
  for(const bad of [{_sb:{T001:null}},{_ded:{T001:'12'}},{_ov:{T001:[]}},{_sig:{T001:true}},
    {_employmentReview:{T001:0}},{_hold:{T001:{reason:'wrong shape'}}},{_log:[null]}]) {
    assert.throws(()=>Core.inspect({...legacy(),...bad}));
  }
});

test('wrappers never silently discard extra top-level employee data',()=>{
  const versioned=Core.makeBackup({period:period(),state:state()}); versioned.T099={d:{}};
  assert.throws(()=>Core.inspect(versioned),/unexpected top-level/);
  assert.throws(()=>Core.inspect({period:period(),device:state(),cloud:{state:state()},T099:{d:{}}}),/unexpected top-level/);
});

test('summary reports only observed stored entries and flags',()=>{
  const result=Core.summarize(state());
  assert.deepEqual(result,{employeeRecords:2,attendanceEntries:3,partialHoursEntries:1,reviewedEmployees:1,
    signatures:1,deductions:1,standby:1,auditEntries:1,savedAt:new Date(state()._ts).toISOString(),stateTimestamp:state()._ts});
  assert.equal(Core.summarize({}).employeeRecords,0); assert.equal(Core.summarize({}).savedAt,null);
});

test('same run identity is required and label wording alone is irrelevant',()=>{
  const item=candidate(); item.period.label='A different display label';
  assert.equal(Core.assessRestore(item,period()).ok,true);
  item.period.id='nov-2026';
  const result=Core.assessRestore(item,period()); assert.equal(result.ok,false);
  assert.match(result.errors.join(' '),/belongs to nov-2026/);
});

test('period dates, payday, definitions and reasons must agree before restoration',()=>{
  for(const alter of [
    p=>p.payday='2026-12-19', p=>p.days[1].def='NW', p=>p.days[2].why='A changed reason',
    p=>p.days[1].lock=true, p=>{p.start='2026-12-15';p.days.shift()}
  ]) {
    const item=candidate(); alter(item.period);
    assert.equal(Core.assessRestore(item,period()).ok,false);
  }
});

test('old backups without lock flags match the equivalent default locks',()=>{
  const item=candidate(); item.period.days.forEach(day=>delete day.lock);
  assert.equal(Core.assessRestore(item,period()).ok,true);
  const current=period(); current.days[0].lock=true;
  assert.equal(Core.assessRestore(item,current).ok,false);
});

test('invalid or incomplete day grids block restoration',()=>{
  for(const alter of [
    p=>delete p.days, p=>p.days=[], p=>p.days.splice(1,1), p=>p.days[1]=clone(p.days[0]),
    p=>p.days.reverse(), p=>p.days[0].d='2026-02-30', p=>p.days[0].def='unexpected',
    p=>p.start='2026-12-13', p=>p.payday='invalid'
  ]) {
    const item=candidate(); alter(item.period);
    assert.equal(Core.assessRestore(item,period()).ok,false);
  }
  assert.equal(Core.assessRestore(candidate(),null).ok,false);
});

test('entries from dates outside the matched run block restoration',()=>{
  const item=candidate(); item.state.T001.d['2026-11-19']='W';
  const result=Core.assessRestore(item,period());
  assert.equal(result.ok,false); assert.match(result.errors.join(' '),/outside this run: 2026-11-19/);
});

test('comparison separates employee changes, run metadata and timestamps',()=>{
  const before=state(), after=state();
  delete after.T002; after.T003={d:{'2026-12-15':'W'},done:false};
  after.T001.d['2026-12-15']='W'; after.T001.note='Source B';
  after._ded.T001.l='17'; after._sig.T004={fid:'another-synthetic-file'}; after._ts++;
  const original=clone(before), result=Core.compareStates(before,after);
  assert.deepEqual(result.addedCodes,['T003']); assert.deepEqual(result.removedCodes,['T002']);
  assert.deepEqual(result.changedEmployees,[{code:'T001',fields:['d.2026-12-15','note']}]);
  assert.deepEqual(result.metadataChanges,['_ded','_sig']); assert.equal(result.timestampChanged,true);
  assert.equal(result.sameContent,false); assert.equal(result.equal,false); assert.deepEqual(before,original);
});

test('key order does not create changes and timestamp-only differences do not pick a winner',()=>{
  const before=state(), after=Object.fromEntries(Object.entries(state()).reverse());
  after.T001=Object.fromEntries(Object.entries(after.T001).reverse());
  assert.equal(Core.compareStates(before,after).equal,true);
  after._ts++;
  const result=Core.compareStates(before,after);
  assert.equal(result.equal,false); assert.equal(result.sameContent,true); assert.equal(result.timestampChanged,true);
  assert.equal(result.preferred,undefined); assert.deepEqual(result.changedEmployees,[]);
});

test('export requires a valid period and does not invent missing payroll metadata',()=>{
  assert.throws(()=>Core.makeBackup({period:null,state:state()}),/Cannot create/);
  const incomplete=period(); delete incomplete.days;
  assert.throws(()=>Core.makeBackup({period:incomplete,state:state()}),/day grid/);
  assert.throws(()=>Core.makeBackup({period:period(),state:state(),roster:[]}),/reference roster/);
  assert.throws(()=>Core.makeBackup({period:period(),state:state(),exportedAt:'invalid'}),/valid backup export time/);
});

test('filenames identify month, purpose and exact UTC export time without unsafe path characters',()=>{
  assert.equal(Core.filename(period(),'2026-12-15T09:00:00+02:00'),'December_2026_backup_2026-12-15T07-00-00-000Z.json');
  const name=Core.filename({label:'../December: test / payroll'},'2026-12-15T07:00:00.123Z','before restore');
  assert.equal(name,'December_test_payroll_before_restore_2026-12-15T07-00-00-123Z.json');
  assert.equal(/[\\/]/.test(name),false); assert.throws(()=>Core.filename(period(),'not-a-date'),/valid backup export time/);
});

test('browser global and CommonJS expose the same contract',()=>{
  const context=vm.createContext({window:{}});
  vm.runInContext(fs.readFileSync(__dirname+'/../docs/backup-core.js','utf8'),context);
  assert.equal(context.window.BackupCore.FORMAT,Core.FORMAT);
  assert.deepEqual(Object.keys(context.window.BackupCore).sort(),Object.keys(Core).sort());
  assert.equal(context.window.BackupCore.inspect(legacy()).choices[0].summary.employeeRecords,2);
});
