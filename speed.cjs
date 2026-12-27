const {chromium}=require('playwright-core');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const site='https://kronarub.github.io/sobes/';
const channel=process.env.SIGNAL;
const only=channel==='MQTT'?'joinRoom':'joinNostr';
let phase='setup';
(async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const host=await browser.newPage(), phone=await browser.newPage({viewport:{width:375,height:812},hasTouch:true,isMobile:true});
  for(const p of [host,phone]){
   p.setDefaultTimeout(36000);
   await p.route('**/peerjs.min.js',r=>r.abort());
   await p.route('**/backup.mjs*',r=>r.fulfill({contentType:'text/javascript',body:"export {"+only+"} from './isolate.mjs'"}));
   await p.route('**/isolate.mjs',r=>r.fulfill({contentType:'text/javascript',path:'backup.mjs'}));
   await p.route('**/sobes/**',async r=>{
    if(r.request().resourceType()!=='document')return r.fallback();
    const response=await r.fetch(),original=await response.text();
    let html=fs.readFileSync('index.html','utf8');
    for(const [key,field] of [['__METERED_APP__','meteredApp'],['__METERED_TURN_API_KEY__','meteredKey']])
     html=html.replace(key,original.split("const "+field+"='")[1].split("'")[0]);
    await r.fulfill({response,body:html});
   });
   await p.addInitScript(()=>{
    const RTC=window.RTCPeerConnection;
    window.RTCPeerConnection=class extends RTC{
     constructor(o){super({...o,iceTransportPolicy:'relay',iceServers:o.iceServers.filter(s=>s.username&&s.username!=='peerjs')})}
    }
   });
  }
  await host.goto(site);await host.click('#btn-create-host');
  await host.waitForSelector('#btn-copy-link:enabled');
  await phone.goto(await host.getAttribute('#btn-copy-link','data-url'));
  await phone.fill('#input-join-name','Скорость');
  const ready=async()=>{
   await phone.getByText('Ты в игре',{exact:true}).waitFor();
   await host.locator('.roster small').filter({hasText:channel}).waitFor();
   const ms=Date.now()-t;
   console.log(channel,phase,ms,'ms');
   if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
     '- '+channel+' / '+phase+' — '+ms+' ms\n');
   assert.equal(await host.locator('.roster .person').count(),1);
  };
  phase='join';let t=Date.now();await phone.tap('#btn-join-game');await ready();
  phase='reload';t=Date.now();await phone.reload();await ready();
  phase='offline';await phone.context().setOffline(true);await phone.waitForTimeout(2400);
  t=Date.now();await phone.context().setOffline(false);await ready();
  phase='background';
  const visible=hidden=>phone.evaluate(value=>{
    Object.defineProperty(document,'hidden',{value,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  await visible(true);
  await phone.context().setOffline(true);
  await phone.waitForTimeout(600);
  await phone.context().setOffline(false);
  await phone.waitForTimeout(2500);
  const recent=()=>phone.evaluate(()=>JSON.parse(localStorage.getItem('sobes:network:v1')).map(r=>r[4]));
  const before=await recent();
  const hidden=before.lastIndexOf('page.hidden');
  assert(hidden>=0&&before.slice(hidden).includes('retry.deferred'));
  assert(!before.slice(hidden).some(e=>['client.retry','turn.request'].includes(e)));
  t=Date.now();await visible(false);await ready();
  await phone.waitForTimeout(450);
  const after=(await recent()).slice(hidden);
  assert(after.includes('retry.wake'));
  assert.equal(after.filter(e=>e==='client.retry').length,1);
  console.log('No hidden retry or TURN fetch. One immediate reconnect on foreground.');
  phase='log';
  await phone.click('#network-log');
  const log=await phone.inputValue('#log-text');
  assert(log.includes('network.offline')&&log.includes('network.online')&&log.includes('client.join'));
  assert(log.includes(channel.toLowerCase()+'.ready')&&log.includes('ice.relay'));
  assert(!/Скорость|https?:|turn:|credential|apiKey|[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/i.test(log));
  const pending=phone.waitForEvent('download');
  await phone.click('#log-save');
  const download=await pending;
  assert.equal(download.suggestedFilename(),'sobes-network.txt');
  assert(fs.readFileSync(await download.path(),'utf8').includes('client.retry'));
  await phone.evaluate(()=>{
    Object.defineProperty(navigator,'canShare',{value:()=>true});
    Object.defineProperty(navigator,'share',{value:async d=>{window.shared=await d.files[0].text()}});
  });
  await phone.click('#log-share');
  await phone.waitForFunction(()=>window.shared?.includes('client.retry'));
  await phone.click('#log-clear');
  assert(!(await phone.inputValue('#log-text')).includes('client.retry'));
  console.log('Log survived reload, redaction, download, simulated share and clear passed');
 }finally{await browser.close()}
})().catch(err=>{console.error(channel,phase,err.name,err.stack.match(/speed.cjs:\d+/)?.[0]);process.exitCode=1});
