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
   console.log(channel,phase,Date.now()-t,'ms');
   assert.equal(await host.locator('.roster .person').count(),1);
  };
  phase='join';let t=Date.now();await phone.tap('#btn-join-game');await ready();
  phase='reload';t=Date.now();await phone.reload();await ready();
  phase='offline';await phone.context().setOffline(true);await phone.waitForTimeout(2400);
  t=Date.now();await phone.context().setOffline(false);await ready();
 }finally{await browser.close()}
})().catch(err=>{console.error(channel,phase,err.name,err.stack.match(/speed.cjs:\d+/)?.[0]);process.exitCode=1});
