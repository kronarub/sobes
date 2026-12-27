const {chromium,firefox}=require('playwright-core');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const site='https://kronarub.github.io/sobes/';

let phase='setup';
(async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 const desktop=await firefox.launch();
 try{
  const host=await desktop.newPage(), phone=await browser.newPage({viewport:{width:375,height:812},hasTouch:true,isMobile:true});
  for(const p of [host,phone]){
   p.setDefaultTimeout(36000);
   await p.route('**/peerjs.min.js',r=>r.abort());
   await p.route('**/backup.mjs*',r=>r.fulfill({contentType:'text/javascript',path:'backup.mjs'}));
   await p.route('**/sobes/**',async r=>{
    if(r.request().resourceType()!=='document')return r.fallback();
    const response=await r.fetch(),original=await response.text();
    let html=fs.readFileSync('index.html','utf8');
    for(const [key,field] of [['__METERED_APP__','meteredApp'],['__METERED_TURN_API_KEY__','meteredKey']])
     html=html.replace(key,original.split("const "+field+"='")[1].split("'")[0]);
    // Only the test page can drop one signaling path's application messages.
    const marker='if(!alive()||typeof raw';
    assert.equal(html.split(marker).length,2,'Expected one message handler');
    html=html.replace(marker,'if(window.mute===prefix){window.dropped++;return}'+marker);
    await r.fulfill({response,body:html});
   });
   await p.addInitScript(()=>{
    window.pcs=[];const RTC=window.RTCPeerConnection;
    window.RTCPeerConnection=class extends RTC{
     constructor(o){super({...o,iceTransportPolicy:'relay',iceServers:o.iceServers.filter(s=>s.username&&s.username!=='peerjs')});window.pcs.push(this)}
    }
   });
  }
  await host.goto(site);await host.click('#btn-create-host');
  await host.waitForSelector('#btn-copy-link:enabled');
  await phone.goto(await host.getAttribute('#btn-copy-link','data-url'));
  await phone.fill('#input-join-name','Скорость');
  phase='join';
  await phone.tap('#btn-join-game');
  await phone.getByText('Ты в игре',{exact:true}).waitFor();
  const status=()=>host.locator('.roster small').filter({hasText:'В игре'}).first().innerText();
  const original=await status();
  phase='standby';
  await phone.waitForFunction(()=>JSON.parse(localStorage.getItem('sobes:network:v1')||'[]').some(row=>row[4].endsWith('.standby')));
  await host.click('[data-timer="0"]');
  for(let i=0;i<2;i++)await host.click('#btn-add-bot');
  await host.click('#btn-start-game');
  const draft='Я оставил здесь очень важный черновик';
  await phone.fill('#ice-input',draft);
  phase='brief Firefox disconnect';
  for(const ms of [226,310]){
   await host.evaluate(async delay=>{
    const connected=window.pcs.filter(pc=>pc.connectionState==='connected');
    if(!connected.length)throw Error('Missing RTC');
    for(const pc of connected){
      Object.defineProperty(pc,'connectionState',{configurable:true,value:'disconnected'});
      pc.dispatchEvent(new Event('connectionstatechange'));
    }
    await new Promise(resolve=>setTimeout(resolve,delay));
    for(const pc of connected){
      delete pc.connectionState;
      pc.dispatchEvent(new Event('connectionstatechange'));
    }
   },ms);
   await host.waitForTimeout(600);
   assert(!(await host.innerText('.roster')).includes('Нет связи'));
  }
  await host.click('#btn-pause');
  await host.waitForSelector('[data-sync=ok]');
  await host.click('#btn-resume');
  await phone.waitForSelector('#ice-input');
  assert.equal(await phone.inputValue('#ice-input'),draft);
  console.log('Firefox host and Chrome phone through TURN survived 226ms and 310ms disconnects');
  phase='channel switch';
  const start=Date.now();
  await phone.evaluate(prefix=>{window.dropped=0;window.mute=prefix},original.includes('Nostr')?'nostr-':'alt-');
  await phone.waitForFunction(()=>JSON.parse(localStorage.getItem('sobes:network:v1')||'[]').some(row=>row[4].endsWith('.switched')),null,{timeout:13000});
  assert(await phone.evaluate(()=>window.dropped>0),'No messages suppressed on the original channel');
  console.log('Live channel switched in',Date.now()-start,'ms');
  assert.equal(await phone.inputValue('#ice-input'),draft);
  assert.equal(await host.locator('.roster .person').count(),3);
  assert(!await phone.evaluate(()=>JSON.parse(localStorage.getItem('sobes:network:v1')).some(row=>row[4]==='client.retry')));
  await phone.tap('#btn-submit-ice');
  await phone.getByText(/Разминка 2\/3/).first().waitFor();
  console.log('Same draft, same roster, next answer accepted without reconnect');
 }catch(e){
   for(const p of browser.contexts().flatMap(c=>c.pages()))console.log(await p.evaluate(()=>JSON.parse(localStorage.getItem('sobes:network:v1')||'[]').map(r=>r[4]).filter(code=>/mqtt|nostr|retry|heartbeat|error/.test(code)).slice(-22)));
   throw e;
 }finally{await desktop.close();await browser.close()}
})().catch(err=>{console.error(phase,err.name,err.stack.match(/transient.cjs:\d+/)?.[0]);process.exitCode=1});
