/* Payroll records and backup review. Private data stays in the signed-in app.
   Reading or comparing a file never changes the working run. */
(function(){
"use strict";
const D=document;
const clone=value=>JSON.parse(JSON.stringify(value));
function node(tag,text,cls){const n=D.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n}
function time(value){if(!value)return "Not recorded";const d=new Date(value);return Number.isNaN(d.getTime())?"Not recorded":d.toLocaleString("en-ZA",{timeZone:"Africa/Johannesburg"})+" SAST"}
function status(){
 if(typeof fbUser==="undefined"||!fbUser)return {ready:false,summary:"Sign in to load the shared payroll record."};
 if(!PERIOD||!rosterLoaded||!runReady)return {ready:false,summary:"The shared payroll record is still loading."};
 if(cloudConflict)return {ready:false,summary:"Two copies need review. No version has been selected as the shared record."};
 if(!cloudHydrated||!navigator.onLine)return {ready:false,summary:"This device has an offline copy. The shared record has not been confirmed."};
 if(cloudPending||cloudWriting||(st._ts||0)!==remoteStamp)return {ready:false,summary:"This device has changes waiting to save to the shared payroll record."};
 return {ready:true,summary:PERIOD.label+" is loaded from the shared cloud record. Synced does not mean payroll has been checked or paid."};
}
function snapshot(kind){
 if(!PERIOD)throw Error("Load a payroll run before downloading its backup.");
 const s=status();
 return BackupCore.makeBackup({period:clone(periodMeta()),state:clone(st),roster:clone({emps:DATA.emps,standby:DATA.standby}),
  source:{kind:kind||"download",sync:s.ready?"cloud-confirmed":cloudConflict?"conflict":cloudPending?"device-pending":"unconfirmed",serverVersion:remoteStamp||0}});
}
function download(value,name){
 const a=node("a"),url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:"application/json"}));
 a.href=url;a.download=name;D.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function downloadCurrent(){
 try{const value=snapshot("download");download(value,BackupCore.filename(PERIOD,value.exportedAt));
  ffile("Backup download requested for "+PERIOD.label+". Its filename includes the period and time; check your downloads. The shared run is unchanged.",true)}
 catch(e){ffile(e.message,false)}
}
function dialog(title){
 const old=D.getElementById("payrollBackupDialog");if(old)old.close();
 const d=node("dialog",null,"backup-dialog");d.id="payrollBackupDialog";d.setAttribute("aria-labelledby","backupDialogTitle");
 const h=node("h2",title);h.id="backupDialogTitle";d.appendChild(h);
 const close=node("button","Close","mini");close.type="button";close.onclick=()=>d.close();
 d.addEventListener("close",()=>d.remove());D.body.appendChild(d);
 return {d,close,show(){d.appendChild(close);d.showModal()}};
}
function appendFacts(host,pairs){const dl=node("dl",null,"backup-facts");pairs.forEach(([key,value])=>{dl.appendChild(node("dt",key));dl.appendChild(node("dd",value))});host.appendChild(dl)}
function scopeNote(host){host.appendChild(node("p","A run backup contains attendance, adjustments and receipt references; new backups also include a reference crew list. Uploaded documents, signature images, permanent employee records and the loan ledger are separate. Restoring keeps the base crew list; any crew edits saved within the chosen run entries are restored.","backup-note"))}
function openRecords(){
 if(SIGNMODE)return;
 const ui=dialog("Records & backups"),d=ui.d,s=status();
 d.appendChild(node("p",s.summary,"backup-lead"));
 if(PERIOD)appendFacts(d,[["Open payroll",PERIOD.label],["Attendance period",dmy(PERIOD.start)+" to "+dmy(PERIOD.end)],["Payday",dmy(PERIOD.payday)],
  ["Shared version",remoteStamp?time(remoteStamp):"No saved cloud version confirmed"],["Device version",time(st._ts)]]);
 const where=node("section");where.appendChild(node("h3","Where your records live"));
 appendFacts(where,[["Private cloud","The shared working record for each month. Changes save here after sign-in."],["This device","A working copy for connection interruptions. Check the cloud status before using another device."],["Backup files","Dated recovery snapshots. A newer filename is not proof that its attendance is correct."],["GitHub","The app and its version history. Staff and payroll records stay private in the app."]]);d.appendChild(where);
 const actions=node("div",null,"backup-actions"),save=node("button","Download this run’s backup","btn"),inspect=node("button","Compare a backup file","btn");
 save.disabled=!PERIOD||!runReady;save.onclick=downloadCurrent;inspect.onclick=()=>{d.close();D.getElementById("jfile").click()};actions.append(save,inspect);d.appendChild(actions);
 const prior=st._backupRestore;
 if(prior&&typeof prior.recovery==="string"&&prior.recovery.startsWith("recovery-"+RUNID+"-")){
  const restoreNote=node("p","Latest restore: "+time(prior.at)+". Source: "+prior.file+". Reason: "+prior.reason,"backup-note");d.appendChild(restoreNote);
  const previous=node("button","Download record before that restore","btn"),message=node("p");message.setAttribute("role","status");actions.appendChild(previous);d.appendChild(message);
  previous.onclick=async()=>{
   previous.disabled=true;
   try{const saved=await withLoadTimeout(FB.collection("runs").doc(prior.recovery).get({source:"server"}));if(!saved.exists)throw Error("The earlier recovery record was not found.");const j=saved.data();if(j.run!==RUNID)throw Error("That recovery record belongs to a different run.");
    const value=BackupCore.makeBackup({period:j.period,state:j.state,roster:j.roster,source:{kind:"before-backup-restore",by:j.by,at:j.at}});download(value,BackupCore.filename(j.period,value.exportedAt,"before_restore"));message.textContent="Recovery download requested. Compare the file before any restore.";
   }catch(e){message.textContent=e.message||"Could not load recovery history. Retry when connected."}finally{previous.disabled=false}
  };
 }
 if(cloudConflict){const b=node("button","Compare device and cloud copies","btn warn");b.onclick=()=>{d.close();reviewSyncConflict()};actions.appendChild(b)}
 scopeNote(d);ui.show();
}
function summarise(host,choice){
 const p=choice.period||{},s=choice.summary;
 appendFacts(host,[["File format",choice.label],["Payroll month",p.label||p.id||"Not recorded in this file"],["Attendance period",p.start&&p.end?dmy(p.start)+" to "+dmy(p.end):"Not recorded"],
  ["Payday",p.payday?dmy(p.payday):"Not recorded"],["Saved entries",time(s.stateTimestamp||s.savedAt)],
  ["Employee records",String(s.employeeRecords)],["Recorded day entries",String(s.attendanceEntries)],["Receipts",String(s.signatures)]]);
 if(choice.source&&choice.source.sync)host.appendChild(node("p","Status when downloaded: "+choice.source.sync+". This records save status, not payroll approval.","backup-note"));
}
function renderComparison(host,before,after,beforeLabel,afterLabel){
 const diff=BackupCore.compareStates(clone(before),clone(after)),a=beforeLabel||"Open run",b=afterLabel||"Backup";
 host.replaceChildren();
 host.appendChild(node("h3",a+" compared with "+b));
 if(diff.sameContent){host.appendChild(node("p","The payroll contents match. No replacement is needed."));return diff}
 const totals=node("p",diff.addedCodes.length+" added employee records · "+diff.removedCodes.length+" removed · "+diff.changedEmployees.length+" changed.");host.appendChild(totals);
 if(diff.addedCodes.length)host.appendChild(node("p","Only in "+b+": "+diff.addedCodes.join(", ")));
 if(diff.removedCodes.length)host.appendChild(node("p","Only in "+a+": "+diff.removedCodes.join(", ")));
 if(diff.metadataChanges.length)host.appendChild(node("p","Other changed records: "+diff.metadataChanges.map(k=>({"_ded":"deductions","_sb":"standby","_sig":"receipt signatures","_emp":"crew changes","_log":"change history","_hold":"holds","_employmentReview":"employment reviews"}[k]||k)).join(", ")));
 const details=node("details");details.appendChild(node("summary","Show employee differences"));
 diff.changedEmployees.forEach(item=>{
  const box=node("details"),heading=node("summary",item.code+" — "+item.fields.join(", "));box.appendChild(heading);
  const lines=[];const old=before[item.code]||{},next=after[item.code]||{};
  item.fields.forEach(field=>{
   if(["d","h","o15","o2"].includes(field)){
    const left=old[field]||{},right=next[field]||{};
    [...new Set([...Object.keys(left),...Object.keys(right)])].sort().forEach(day=>{if(JSON.stringify(left[day])!==JSON.stringify(right[day]))lines.push(day+" "+field+": "+(left[day]??"unrecorded")+" → "+(right[day]??"unrecorded"))});
   }else{const read=(record,path)=>path.split(".").reduce((value,key)=>value&&typeof value==="object"?value[key]:undefined,record);lines.push(field+": "+JSON.stringify(read(old,field)??null)+" → "+JSON.stringify(read(next,field)??null))}
  });
  box.appendChild(node("pre",lines.join("\n")));details.appendChild(box);
 });
 if(diff.changedEmployees.length)host.appendChild(details);
 if(diff.metadataChanges.length){
  const other=node("details");other.appendChild(node("summary","Show adjustments, crew edits and receipt differences"));
  diff.metadataChanges.forEach(key=>{
   const label={"_ded":"Deductions","_sb":"Standby","_sig":"Receipt signatures","_emp":"Crew edits","_log":"Change history","_hold":"Holds","_employmentReview":"Employment reviews"}[key]||key;
   other.appendChild(node("h3",label));
   if(key==="_log"){other.appendChild(node("p",(before._log||[]).length+" earlier log entries → "+(after._log||[]).length+" in the selected copy"));return}
   const left=before[key]||{},right=after[key]||{};
   if(typeof left==="object"&&typeof right==="object"&&!Array.isArray(left)&&!Array.isArray(right)){
    const lines=[];[...new Set([...Object.keys(left),...Object.keys(right)])].sort().forEach(code=>{if(JSON.stringify(left[code])!==JSON.stringify(right[code]))lines.push(code+": "+JSON.stringify(left[code]??null)+" → "+JSON.stringify(right[code]??null))});
    other.appendChild(node("pre",lines.join("\n")));
   }else other.appendChild(node("pre",JSON.stringify(left)+" → "+JSON.stringify(right)));
  });host.appendChild(other);
 }
 host.appendChild(node("p","Check these differences against the original timesheets and confirmed corrections. Dates and record counts alone cannot establish which copy is correct.","backup-note"));
 return diff;
}
function restoreError(){
 if(SIGNMODE||!FB||!fbUser||!PERIOD||!rosterLoaded||!runReady)return "Sign in and load the matching payroll run to restore entries.";
 if(cloudConflict)return "Resolve the device/cloud conflict before restoring a file.";
 if(!cloudHydrated||!navigator.onLine)return "Connect and load the shared record before restoring.";
 if(cloudPending||cloudWriting||(st._ts||0)!==remoteStamp)return "Wait for this device’s changes to finish saving before restoring.";
 return "";
}
async function restoreChoice(choice,fileName,token,reason){
 const problem=restoreError();if(problem)throw Error(problem);
 if(token.run!==RUNID||token.generation!==runGeneration||token.user!==fbUser||token.state!==JSON.stringify(st))throw Error("The open run changed. Close this preview and compare the file again.");
 const assessment=BackupCore.assessRestore(choice,PERIOD);if(!assessment.ok)throw Error(assessment.errors.join(" "));
 const run=RUNID,generation=runGeneration,user=fbUser,expected=remoteStamp,oldPeriod=clone(PERIOD),oldState=clone(st);
 const roster=clone({emps:DATA.emps,standby:DATA.standby});
 const stamp=Math.max(Date.now(),expected+1,(oldState._ts||0)+1,(choice.state._ts||0)+1),at=new Date().toISOString();
 const recoveryId="recovery-"+run+"-"+stamp+"-"+Math.random().toString(36).slice(2,9);
 const state=clone(choice.state);
 Object.keys(state).filter(k=>!k.startsWith("_")).forEach(k=>{state[k].done=false;delete state[k].reviewKey});
 state._ts=stamp;state._backupRestore={file:fileName,choice:choice.id,at,by:user.email,reason,recovery:recoveryId};
 state._log=Array.isArray(state._log)?state._log:[];
 state._log.push({ts:at,c:"RUN",f:"BACKUP-RESTORE",o:String(expected),n:fileName,why:reason});
 const runRef=FB.collection("runs").doc(run),registryRef=FB.collection("runs").doc("_periods"),rosterRef=FB.collection("roster").doc(run),recoveryRef=FB.collection("runs").doc(recoveryId);
 cloudWriting=true;cloudStatus("saving a recovery copy and restoring checked entries…","warn");
 try{
  await FB.runTransaction(async tx=>{
   const current=await tx.get(runRef),registry=await tx.get(registryRef),currentRoster=await tx.get(rosterRef);
   if(generation!==runGeneration||fbUser!==user||JSON.stringify(st)!==token.state)throw Error("The run changed while restoring. Compare again.");
   if((current.exists?(current.data()._ts||0):0)!==expected)throw Error("Another device changed the shared run. No restore was made. Reload and compare again.");
   const actual=(registry.exists&&registry.data().list||[]).find(p=>p.id===run);
   const identity=BackupCore.assessRestore(choice,actual);if(!actual||!identity.ok)throw Error("The saved payroll dates changed. Reload and compare again.");
   const crew=currentRoster.exists?currentRoster.data():{};
   if(JSON.stringify({emps:crew.emps||[],standby:crew.standby||[]})!==JSON.stringify(roster))throw Error("The crew list changed. Reload before restoring this backup.");
   tx.set(recoveryRef,{kind:"before-backup-restore",run,period:oldPeriod,state:oldState,roster,by:user.email,at,sourceFile:fileName});
   tx.set(runRef,{_ts:stamp,state,by:user.email,at});
  });
  if(generation!==runGeneration)return;
  if(JSON.stringify(st)!==token.state){
   remoteStamp=stamp;cloudWriting=false;cloudPending=true;cloudConflict=true;
   const changed=Error("The backup was restored in the shared cloud, but this device changed while it was saving. Those device edits are preserved. Review the device/cloud conflict before continuing.");
   changed.restoreCommitted=true;throw changed;
  }
  st=state;remoteStamp=stamp;cloudPending=false;cloudConflict=false;cloudWriting=false;
  lastSnap=JSON.stringify(st);undoStack=[];redoStack=[];persistDevice();markCloudBase(stamp);
  if(window.EmploymentReview)EmploymentReview.reset();
  if(deferredCloudRefresh){const resume=deferredCloudRefresh;deferredCloudRefresh=null;resume()}
  queueWrite();snapUI();renderTabs();renderList();cloudStatus("restored and synced "+new Date().toLocaleTimeString(),"ok");
  ffile("Checked backup restored into "+PERIOD.label+". The earlier shared record is retained in private recovery history. Review attendance before exporting.",true);
 }catch(e){if(generation===runGeneration){cloudWriting=false;if(deferredCloudRefresh){const resume=deferredCloudRefresh;deferredCloudRefresh=null;resume()}cloudStatus(e.restoreCommitted?"backup restored in cloud — device edits need review":"restore not confirmed — compare again",e.restoreCommitted?"error":"warn");if(e.restoreCommitted)ffile(e.message,false)}throw e}
}
async function inspectFile(file){
 if(!file||SIGNMODE)return;
 let result;
 try{if(file.size>10*1024*1024)throw Error("This file is too large for a timesheet backup. Select the run’s JSON backup.");result=BackupCore.inspect(await file.text())}
 catch(e){ffile("Backup could not be opened: "+e.message+". The run was not changed.",false);return}
 const ui=dialog("Compare backup before restoring"),d=ui.d;
 d.appendChild(node("p",file.name,"backup-file"));d.appendChild(node("p","Opening this file has not changed any payroll records."));
 const token={run:RUNID,generation:runGeneration,user:fbUser,state:JSON.stringify(st)};
 const selector=node("select");selector.id="backupChoice";
 const label=node("label","Copy to inspect");label.htmlFor=selector.id;
 if(result.requiresChoice){selector.appendChild(new Option("Choose a copy to compare…",""));d.append(label,selector)}
 result.choices.forEach(c=>selector.appendChild(new Option(c.label,c.id)));
 const body=node("section");body.id="backupPreview";d.appendChild(body);
 const paint=()=>{
  body.replaceChildren();const choice=result.choices.find(c=>c.id===selector.value);
  if(!choice){body.appendChild(node("p","This recovery file contains two versions. Select Device or Cloud to inspect its contents; neither is assumed to be correct."));return}
  summarise(body,choice);
  const warnings=[...(result.warnings||[]),...(choice.warnings||[])];
  const assessment=BackupCore.assessRestore(choice,PERIOD);
  warnings.push(...assessment.warnings,...assessment.errors);
  if(choice.roster){const currentCodes=DATA.emps.map(e=>e.c).sort(),savedCodes=(choice.roster.emps||[]).map(e=>e.c).sort();if(JSON.stringify(currentCodes)!==JSON.stringify(savedCodes))warnings.push("The saved reference crew list differs from the open run. The base crew list is kept; saved in-run crew edits are restored with the entries.")}
  if(warnings.length){const ul=node("ul",null,"backup-warnings");[...new Set(warnings)].forEach(w=>ul.appendChild(node("li",w)));body.appendChild(ul)}
  let diff=null;if(PERIOD&&assessment.ok&&runReady){const compare=node("section");body.appendChild(compare);diff=renderComparison(compare,st,choice.state,"Open run","Backup")}
  scopeNote(body);
  const reasonLabel=node("label","Source checked / reason for restoring"),reason=node("textarea");reason.id="backupRestoreReason";reason.rows=2;reasonLabel.htmlFor=reason.id;
  const acknowledgement=node("label",null,"backup-ack"),check=node("input");check.type="checkbox";
  acknowledgement.append(check,D.createTextNode(" I checked this copy against the source records and want to replace this run’s entries."));
  const button=node("button","Restore checked entries to "+(PERIOD?PERIOD.label:"the matching run"),"btn warn");button.type="button";button.disabled=true;
  const message=node("p",restoreError(),"backup-message");message.setAttribute("role","status");
  const eligible=assessment.ok&&diff&&!diff.sameContent&&!restoreError();
  if(eligible){body.append(reasonLabel,reason,acknowledgement);body.appendChild(node("p","The current shared record will be kept in private recovery history before replacement. Attendance review ticks will be cleared; existing signatures in the chosen file are retained.","backup-note"))}
  else button.hidden=true;
  body.append(button,message);
  const enable=()=>{button.disabled=!eligible||!check.checked||!reason.value.trim()};check.onchange=enable;reason.oninput=enable;
  button.onclick=async()=>{
   if(button.disabled)return;
   if(!confirm("Restore the checked entries from "+file.name+" into "+PERIOD.label+"?\n\nThis replaces the shared run for signed-in devices. Its earlier contents will be retained in private recovery history. Attendance must be reviewed again before export."))return;
   button.disabled=true;selector.disabled=true;message.textContent="Saving recovery history and restoring checked entries…";
   try{await restoreChoice(choice,file.name,token,reason.value.trim());d.close()}
   catch(e){message.textContent=e.message+" Close and compare again before retrying."}
  };
 };
 selector.onchange=paint;paint();ui.show();
}
window.PayrollBackups={status,snapshot,downloadCurrent,openRecords,inspectFile,renderComparison,restoreChoice};
})();
