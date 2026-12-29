const {chromium}=require('playwright-core');
const http=require('node:http');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const server=http.createServer((req,res)=>{
  if(/^\/assets\/[a-z0-9.-]+$/.test(req.url)){
    res.setHeader('content-type',req.url.endsWith('.js')?'text/javascript':'font/woff2');
    return res.end(fs.readFileSync('.'+req.url));
  }
  if(req.url==='/backup.mjs'){
    res.setHeader('content-type','text/javascript');
    return res.end(fs.readFileSync('backup.mjs'));
  }
  res.setHeader('content-type','text/html; charset=utf-8');
  res.end(fs.readFileSync('index.html'));
});
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=process.env.RELAY_SITE || 'http://127.0.0.1:'+server.address().port+'/';
  const browser=await chromium.launch({channel:'chrome'});
  const host=await browser.newPage();
  const phone=await browser.newPage({viewport:{width:375,height:812},isMobile:true,hasTouch:true});
  const errors=[];
  for(const p of [host,phone]){
    p.setDefaultTimeout(35000);
    p.on('pageerror',err=>{errors.push(err.name);console.log(err.name)});
    if(process.env.RELAY_SITE){
      p.on('response',r=>{
        if(new URL(r.url()).hostname.endsWith('.metered.live')) console.log('Metered response',r.status());
      });
      await p.addInitScript(()=>{
        const RTC=window.RTCPeerConnection;
        window.RTCPeerConnection=class extends RTC{
          constructor(options={}){
            const iceServers=(options.iceServers||[]).filter(s=>s.username && s.username!=='peerjs');

            super({...options,iceServers,iceTransportPolicy:'relay'});
            const stats={servers:iceServers.length,relay:0,remote:false,state:'new',remoteRelay:false};
            (window.rtcStats ||= []).push(stats);
            (window.connectionsForTest ||= []).push(this);
            this.addEventListener('icecandidate',e=>{if(e.candidate?.type==='relay')stats.relay++});
            this.addEventListener('signalingstatechange',()=>{if(this.remoteDescription){stats.remote=true;stats.remoteRelay=this.remoteDescription.sdp.includes('typ relay')}});
            this.addEventListener('connectionstatechange',()=>{stats.state=this.connectionState});
          }
        };
      });
      continue;
    }
  }
  try{
    if(process.env.NOSTR){
      for(const page of [phone,host])await page.addInitScript(()=>{
        const Base=window.WebSocket;
        window.WebSocket=class extends Base{
          constructor(url,protocols){
            if(String(protocols).includes('mqtt')||/mqtt|emqx|hivemq/i.test(url)){
              window.blockedMQTT=true;
              super('wss://127.0.0.1:1',protocols);
            }else super(url,protocols);
          }
        };
      });
    }
    if(process.env.BACKUP){
      await host.route('**/peerjs.min.js',r=>r.abort());
      await phone.route('**/peerjs.min.js',r=>r.abort());
    }
    if(process.env.CANDIDATE){
      for(const page of [phone,host]){
        await page.route('**/backup.mjs*',r=>r.fulfill({contentType:'text/javascript',path:'backup.mjs'}));
        await page.route('**/sobes/**',async r=>{
          if(r.request().resourceType()!=='document')return r.fallback();
          const response=await r.fetch();
          const original=await response.text();
          let html=fs.readFileSync('index.html','utf8');
          for(const [key,field] of [['__METERED_APP__','meteredApp'],['__METERED_TURN_API_KEY__','meteredKey']]){
            const value=original.split("const "+field+"='")[1].split("'")[0];
            html=html.replace(key,value);
          }
          await r.fulfill({response,body:html});
        });
      }
    }
    await host.goto(process.env.RELAY_SITE ? url+'?build='+process.env.GITHUB_SHA : url);
    await host.evaluate(()=>document.fonts.ready);
    for(const width of [320,375,768,1280]){
      await host.setViewportSize({width,height:800});
      assert(await host.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'layout overflow '+width);
    }
    const live=process.env.RELAY_SITE&&!process.env.CANDIDATE;
    const expected=live?process.env.GITHUB_SHA.slice(0,8):'DEV';
    assert.equal(await host.textContent('#build-id'),expected);
    await host.click('#build-info');
    if(live)await host.getByText('Открыта актуальная версия.',{exact:true}).waitFor();
    await host.click('#build-dialog form button');
    if(live){
      await host.bringToFront();
      await host.click('#btn-motion');
      await host.check('#motion-dialog [value=on]');
      await host.click('#preview-motion');
      await host.locator('.cue-file strong').filter({hasText:'Разминка'}).waitFor({timeout:3000});
      console.log('Motion preview visible on build',expected);
    }
    await host.click('#btn-create-host');
    await host.waitForSelector('#qr-container img:visible, #qr-container canvas:visible');
    const link=await host.getAttribute('#btn-copy-link','data-url');
    assert.equal(link.includes('via=mqtt'),!!process.env.BACKUP);
    console.log('QR created');
    await host.click('[data-timer="0"]');
    for(let i=0;i<2;i++)await host.click('#btn-add-bot');
    await host.click('#check-turn');
    await host.waitForFunction(()=>/выдал|не ответил/.test(document.querySelector('#turn-report')?.textContent||''));
    console.log('Relay check:',await host.innerText('#turn-report'));
    if(process.env.RELAY_SITE){
      if(!process.env.BACKUP)assert((await host.innerText('body')).includes('Metered'));
      assert((await host.innerText('#turn-report')).includes('выдал'));
    }
    await phone.goto(process.env.RELAY_SITE ? link+'&build='+process.env.GITHUB_SHA : link);
    assert(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(await phone.textContent('#build-id'),expected);
    if(live)assert.equal(new URL(link).searchParams.get('v'),expected);
    assert.equal(await phone.textContent('#build-alert'),'');
    console.log('Build labels verified on both screens',expected);
    await phone.fill('#input-join-name','Тест');
    await phone.tap('#btn-join-game');
    await host.waitForSelector('#btn-start-game:enabled');
    if(process.env.NOSTR){
      assert(await phone.evaluate(()=>window.blockedMQTT));
      assert((await host.innerText('.roster')).includes('Nostr'));
      console.log('PeerJS and MQTT unavailable, joined via Nostr');
    }
    if(process.env.RELAY_SITE){
      for(const page of [host,phone])await page.waitForFunction(async()=>{
        for(const connection of window.connectionsForTest||[]){
          if(connection.connectionState!=='connected')continue;
          const stats=await connection.getStats();
          for(const row of stats.values()){
            if(row.type!=='transport'||!row.selectedCandidatePairId)continue;
            const pair=stats.get(row.selectedCandidatePairId);
            if(pair?.state==='succeeded'&&stats.get(pair.localCandidateId)?.candidateType==='relay')return true;
          }
        }
        return false;
      });
      console.log('Selected TURN pairs verified on both screens');
    }
    console.log('Connected via WebRTC');
    await host.click('#btn-start-game');
    for(let round=1;round<=3;round++){
      for(let i=0;i<4-round;i++){
        await phone.waitForSelector('#ice-input');
        if(round===1 && i===1 && !process.env.BACKUP){
          const savedPrompt=await phone.innerText('.ph-ice h2');
          await phone.reload();
          // The same tab resumes automatically.
          await phone.waitForSelector('#ice-input');
          assert.equal(await phone.innerText('.ph-ice h2'),savedPrompt);
          assert((await phone.innerText('.ph-stripe')).includes('2/3'));
          console.log('Rejoined at question 2');
        }
        await phone.fill('#ice-input','я очень люблю пить холодный чай');
        await phone.tap('#btn-submit-ice');
        await phone.waitForFunction(()=>!document.querySelector('#ice-input')?.value);
      }
      for(let i=0;i<(round===3?1:2);i++){
        await phone.waitForSelector('#btn-start-for-me');
        if(round===1 && !i){
          await phone.locator('[data-bank-id]').first().tap();
          await phone.locator('[data-tray-idx]').first().tap();
          await phone.tap('#btn-remove-sel');
          assert.equal(await phone.locator('[data-tray-idx]').count(),0);
        }
        await phone.tap('#btn-start-for-me');
        if(round===3){
          await phone.tap('[data-select-slot=B]');
          await phone.tap('#btn-start-for-me');
        }
        assert(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await phone.tap('#btn-submit-resp');
        await phone.waitForFunction(()=>!document.querySelector('[data-tray-idx]'));
        if(i===0&&round!==3)await phone.getByText('Вопрос собеседования 2/2').waitFor();
      }
      for(let i=0;i<(round===3?1:3);i++){
        await phone.waitForSelector('[data-vote-target], .win-window:has-text("Твой ответ участвует"), .win-window:has-text("Голоса подсчитаны")');
        if(await phone.locator('[data-vote-target]').count())await phone.locator('[data-vote-target]').first().tap();
        await host.waitForSelector('#btn-next-matchup');
        await phone.getByText('Голоса подсчитаны!').waitFor();
        await host.click('#btn-next-matchup');
        await phone.getByText('Голоса подсчитаны!').waitFor({state:'hidden'});
      }
      if(round<3)await host.click('#btn-next-round');
      console.log('Round',round,'passed');
    }
    await host.waitForSelector('#btn-play-again');
    assert.equal(await phone.textContent('#build-id'),expected);
    await phone.goto(url+'?room=TEST&v=00000000');
    await phone.getByText(/Версии отличаются/).first().waitFor();
    console.log('Mismatched invitation detected');
    assert.deepEqual(errors,[]);
  }finally{for(const p of [host,phone])console.log('ICE stats',JSON.stringify(await p.evaluate(()=>window.rtcStats?.slice(-10))));await browser.close()}
})().catch(err=>{console.error(err.name,err.stack?.match(/browser-test.cjs:\d+/)?.[0]);process.exitCode=1}).finally(()=>server.close());
