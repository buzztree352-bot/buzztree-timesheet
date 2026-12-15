/* Synthetic localhost test of the live service worker update and offline shell. */
const {chromium}=require("playwright");
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const docs=path.join(__dirname,"../docs"),next=fs.readFileSync(path.join(docs,"sw.js"),"utf8");
const expectedCache=next.match(/const CACHE_VERSION="([^"]+)"/)[1];
const expectedApp=fs.readFileSync(path.join(docs,"index.html"),"utf8").match(/const APP_VERSION="([^"]+)"/)[1];
const old = 'self.addEventListener("install",e=>e.waitUntil(caches.open("test-old").then(c=>c.put("employment-review.js",new Response("window.EmploymentReview={legacy:true};",{headers:{"Content-Type":"application/javascript"}}))).then(()=>self.skipWaiting())));self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));self.addEventListener("fetch",e=>{if(new URL(e.request.url).pathname.endsWith("employment-review.js"))e.respondWith(caches.match(e.request.url,{ignoreSearch:true}).then(r=>r||fetch(e.request)))})';
let upgraded=false, requests=[];
const app=http.createServer((req,res)=>{
 const u=new URL(req.url,"http://localhost"),name=u.pathname.slice(1)||"index.html";
 if(name==="sw.js"){res.setHeader("Content-Type","application/javascript");res.setHeader("Cache-Control","no-store");res.end(upgraded?next:old);return}
 if(!/^(?:[\w.-]+\/)*[\w.-]+$/.test(name)){res.statusCode=404;res.end();return}
 const f=path.join(docs,name);
 if(!fs.existsSync(f)||!fs.statSync(f).isFile()){res.statusCode=404;res.end();return}
 if(u.search)requests.push(name+u.search);
 res.setHeader("Content-Type",name.endsWith(".js")||name.endsWith(".mjs")?"application/javascript":name.endsWith(".html")?"text/html":name.endsWith(".css")?"text/css":"application/octet-stream");
 res.end(name==="config.js"?"window.__FBCONFIG={};":fs.readFileSync(f));
});
(async()=>{
 let browser;
 try{
  await new Promise(resolve=>app.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+app.address().port;
  browser=await chromium.launch({headless:true,...(process.env.TEST_BROWSER_CHANNEL?{channel:process.env.TEST_BROWSER_CHANNEL}:{})});
  const context=await browser.newContext();const page=await context.newPage();
  await context.route(/^https:/,route=>route.abort());
  await page.goto(origin);
  await page.evaluate(()=>navigator.serviceWorker.register("sw.js"));
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  assert.equal(await page.evaluate(async()=>String(await (await fetch("employment-review.js?v=att1")).text()).includes("legacy:true")),true);
  upgraded=true;
  await page.evaluate(async()=>{const changed=new Promise(resolve=>navigator.serviceWorker.addEventListener("controllerchange",resolve,{once:true}));const reg=await navigator.serviceWorker.getRegistration();await reg.update();await changed});
  await page.waitForFunction(async expected=>await caches.has(expected)&&!await caches.has("test-old"),expectedCache);
  await page.reload();
  const versions=await page.evaluate(()=>({employment:window.EmploymentReview,printing:window.PAYPRINTUI,cache:[...document.scripts].map(x=>x.src)}));assert.equal(versions.employment?.attendanceSafe&&versions.printing?.attendanceSafe,true,JSON.stringify(versions));
  for(const asset of ["employment-review.js","payprint.js","bulk-attendance.js","payroll-workspace.js"])assert.ok(requests.includes(asset+"?v=att1"),asset+" freshly cached");
  for(const asset of ["backup-core.js","payroll-backups.js","payroll-backups.css"])assert.ok(requests.includes(asset+"?v=records1"),asset+" freshly cached");
  await context.setOffline(true);await page.reload({waitUntil:"load"});
  assert.equal(await page.evaluate(()=>window.EmploymentReview.attendanceSafe&&window.PAYPRINTUI.attendanceSafe&&!!window.BULKUI),true);
  assert.equal(await page.evaluate(expected=>typeof dayVal==="function"&&APP_VERSION===expected&&!!window.BackupCore&&!!window.PayrollBackups,expectedApp),true);
  console.log("PASS: old cache upgraded, revision-specific assets installed, updated shell and safeguards work on offline reload");
 }finally{if(browser)await browser.close();app.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
