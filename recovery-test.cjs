const {chromium} = require('playwright-core');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const mime = {'.js':'text/javascript', '.mjs':'text/javascript', '.woff2':'font/woff2', '.html':'text/html; charset=utf-8'};
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const file = pathname === '/' ? '/index.html' : pathname;
  if (!/^\/(index\.html|backup\.mjs|assets\/[\w.-]+)$/.test(file)) return res.writeHead(404).end();
  fs.readFile(path.join(__dirname,file), (err,data) => {
    if (err) return res.writeHead(404).end();
    res.writeHead(200, {'Content-Type':mime[path.extname(file)] || 'application/octet-stream','Cache-Control':'no-store'});
    res.end(data);
  });
});

const player = 'Кандидат 42';
const draft = 'Карманный принтер съел мою любимую кружку';
const words = (phone, selector='.ph-tray') => phone.locator(selector+' [data-tray-idx]').allTextContents();

async function roster(host,timed=false) {
  const people = host.locator('.roster .person');
  await people.filter({hasText:player}).locator('small').filter({hasText:/Пишет|В игре/}).waitFor();
  assert.equal(await people.count(),3);
  assert.equal(await people.filter({hasText:player}).count(),1);
  assert.equal(await host.locator('[data-clock]').count(),timed?1:0);
}

async function scores(page) {
  await page.locator('.vt-ranking .vt-score').first().waitFor();
  const rows = await page.locator('.vt-line').evaluateAll(lines => lines.map(line => ({
    name:line.querySelector('.vt-who strong').textContent.replace(/ \(ты\)$/,''),
    score:Number(line.querySelector('.vt-score').textContent.replace(/\s/g,'')),
    gain:line.querySelector('.vt-gain')?.textContent || ''
  })));
  assert.equal(rows.length,3);
  assert.equal(new Set(rows.map(r=>r.name)).size,3);
  assert.equal(rows.filter(r=>r.name===player).length,1);
  assert(rows.every(r=>Number.isFinite(r.score)) && rows.some(r=>r.score>0));
  return rows;
}

async function resumeGame(host,phone){
  await phone.waitForSelector('.paused');
  assert.equal(await phone.locator('#btn-resume,#btn-pause,#ice-input,[data-vote-target]').count(),0);
  assert.deepEqual(await phone.locator('[data-clock]').allTextContents(),await host.locator('[data-clock]').allTextContents());
  await host.waitForSelector('#pause-sync [data-sync=ok]');
  await host.click('#btn-resume:enabled');
  await phone.locator('.paused').waitFor({state:'hidden'});
}
const {checkBuild}=require('./test-support.cjs');
async function open(page,url){
  await page.goto(url);
  if(process.env.LIVE_SITE)await checkBuild(page);
}
async function closedTabs(browser,url,errors){
  const profile=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'sobes-host-'));
  const launch=()=>chromium.launchPersistentContext(profile,{channel:'chrome'});
  let screen=await launch();
  const mobile=await browser.newContext({viewport:{width:375,height:812},isMobile:true,hasTouch:true});
  const stranger=await browser.newContext();
  const monitor=ctx=>{
    ctx.setDefaultTimeout(45000);
    ctx.on('weberror',error=>errors.push(error.error().name));
  };
  for(const ctx of [screen,mobile,stranger])monitor(ctx);
  try{
    let h=await screen.newPage(),p=await mobile.newPage();
    await open(h,url);
    await h.click('#btn-create-host');
    await h.waitForSelector('#btn-copy-link:enabled');
    const link=await h.getAttribute('#btn-copy-link','data-url');
    await h.evaluate(()=>{
      const button=document.querySelector('#check-turn');
      for(let i=0;i<20;i++)button.click();
    });
    await h.click('[data-timer="120"]');
    assert(await h.isDisabled('#check-turn'));
    assert.equal(await h.getAttribute('#check-turn','aria-busy'),'true');
    for(let i=0;i<2;i++)await h.click('#btn-add-bot');
    await open(p,link);
    // Drop decoded snapshots only. Keep the actual data channel, PING and PONG alive.
    await p.evaluate(()=>{
      const connect=Peer.prototype.connect;
      const probe=window.syncProbe={joins:0,block:false,dropped:0,pongs:0};
      Peer.prototype.connect=function(...args){
        probe.joins++;
        const channel=connect.apply(this,args);
        probe.sent=[];
        const send=channel.send;
        channel.send=function(msg,...args){
          if(msg.type==='SUBMIT_ICEBREAKER')probe.sent.push(Date.now());
          return send.call(this,msg,...args);
        };
        const on=channel.on;
        channel.on=function(event,callback,...rest){
          if(event!=='data')return on.call(this,event,callback,...rest);
          return on.call(this,event,msg=>{
            if(msg?.type==='PONG')probe.pongs++;
            if(msg?.type==='STATE_SYNC'&&probe.block){
              probe.dropped++;
              return;
            }
            callback(msg);
          },...rest);
        };
        return channel;
      };
    });
    await p.fill('#input-join-name',player);
    await p.tap('#btn-join-game');
    await roster(h);
    await h.click('#btn-start-game:enabled');
    await p.fill('#ice-input','У меня есть целых пять слов');
    await p.evaluate(()=>{
      window.syncProbe.block=true;
      const button=document.querySelector('#btn-submit-ice');
      for(let i=0;i<20;i++)button.click();
    });
    assert(await p.isDisabled('#btn-submit-ice'));
    assert(await p.locator('#ice-input').evaluate(t=>t.readOnly));
    await p.waitForTimeout(9000);
    assert.equal(await p.textContent('#btn-submit-ice'),'Отправлено');
    assert.equal(await p.evaluate(()=>window.syncProbe.sent.length),1);
    assert(await p.isDisabled('#btn-submit-ice'));
    await p.waitForFunction(()=>window.syncProbe.sent.length>=2);
    assert(await p.evaluate(()=>window.syncProbe.sent[1]-window.syncProbe.sent[0]>=10000));
    await p.evaluate(()=>{window.syncProbe.block=false;window.syncProbe.dropped=0});
    console.log('20 taps sent one answer, blocked for 10s or more, TURN lock survived lobby redraw');
    await p.getByText('Разминка 2/3',{exact:false}).first().waitFor();
    await p.fill('#ice-input',draft);
    assert(await p.isEnabled('#btn-submit-ice'));
    await p.evaluate(()=>{window.syncProbe.block=true});
    await h.click('#btn-pause');
    await p.waitForFunction(()=>window.syncProbe.dropped>0);
    await h.waitForSelector('#pause-sync [data-sync=waiting]');
    let warning='';
    h.once('dialog',async dialog=>{warning=dialog.message();await dialog.dismiss()});
    await h.click('#btn-resume');
    assert(warning.includes(player));
    await h.waitForSelector('.paused');
    assert.equal(await p.inputValue('#ice-input'),draft);
    await p.evaluate(()=>{window.syncProbe.pongs=0;window.syncProbe.block=false});
    await p.waitForSelector('.paused');
    await h.waitForSelector('#pause-sync [data-sync=ok]');
    assert.deepEqual(await p.locator('[data-clock]').allTextContents(),await h.locator('[data-clock]').allTextContents());
    assert(await p.evaluate(()=>window.syncProbe.pongs>0));
    await p.evaluate(()=>{window.syncProbe.block=true;window.syncProbe.dropped=0});
    await h.click('#btn-resume');
    await p.waitForFunction(()=>window.syncProbe.dropped>0);
    await p.evaluate(()=>{window.syncProbe.block=false});
    await p.waitForSelector('#ice-input');
    assert.equal(await p.evaluate(()=>window.syncProbe.joins),1);
    console.log('Missed pause and resume recovered by heartbeat, warning cancelled, ACK received, same data channel');
    assert.equal(await p.inputValue('#ice-input'),draft);
    console.log('Manual host pause blocked phone controls and retained active draft');
    const prompt=await p.innerText('.ph-ice h2');
    await p.close();
    for(const name of ['Новичок',player]){
      const other=await stranger.newPage();
      await open(other,link);
      await other.fill('#input-join-name',name);
      await other.click('#btn-join-game');
      await other.locator('.err').filter({hasText:'Игра уже идёт'}).waitFor();
      assert.equal(await other.locator('#ice-input').count(),0);
      assert.equal(await h.locator('.roster .person').count(),3);
      await other.close();
    }
    console.log('Late entry denied, including the disconnected player’s exact name');
    p=await mobile.newPage();
    await open(p,link);
    await p.waitForSelector('#ice-input');
    assert.equal(await p.inputValue('#ice-input'),draft);
    assert.equal(await p.innerText('.ph-ice h2'),prompt);
    await roster(h,true);
    console.log('QR reopened after closing player tab with draft and slot intact');
    await screen.setOffline(true);
    await h.locator('.net-bar').filter({hasText:'Нет сети'}).waitFor();
    await p.locator('#retry').waitFor();
    await screen.setOffline(false);
    await resumeGame(h,p);
    await roster(h,true);
    await p.waitForSelector('#ice-input');
    assert.equal(await p.inputValue('#ice-input'),draft);
    console.log('Host offline and online, room and player recovered');
    await p.close();
    await h.close();
    await screen.close();
    screen=await launch();
    monitor(screen);
    h=await screen.newPage();
    await h.clock.install();
    await open(h,url);
    await h.click('[data-resume]');
    p=await mobile.newPage();
    await open(p,url);
    await p.evaluate(()=>{
      const connect=Peer.prototype.connect;
      Peer.prototype.connect=function(...args){
        const channel=connect.apply(this,args);
        const send=channel.send.bind(channel);
        channel.send=msg=>{
          if(msg.type==='SUBMIT_ICEBREAKER'&&msg.slot===2){
            window.releaseAnswer=()=>send(msg);
          }else return send(msg);
        };
        return channel;
      };
    });
    await p.tap('[data-resume]');
    await resumeGame(h,p);
    await p.waitForSelector('#ice-input');
    await roster(h,true);
    assert.equal(await p.inputValue('#ice-input'),draft);
    assert.equal(await p.innerText('.ph-ice h2'),prompt);
    await p.tap('#btn-submit-ice');
    await p.getByText('Разминка 3/3',{exact:false}).first().waitFor();
    console.log('Chrome fully restarted with host profile and player tab reopened from home, same roster, next submission accepted');
    async function expire(){
      const left=await h.evaluate(()=>JSON.parse(sessionStorage.getItem('sobes:session:v3')).game.deadline-Date.now());
      assert(left>0);
      await h.clock.fastForward(left+300);
      await h.waitForSelector('[data-grace]',{timeout:4000});
    }
    await p.fill('#ice-input',draft);
    await p.tap('#btn-submit-ice');
    await p.waitForFunction(()=>!!window.releaseAnswer);
    await expire();
    await p.waitForSelector('[data-grace]');
    assert.equal(await p.innerText('[data-grace]'),'Отправлено');
    await p.evaluate(()=>window.releaseAnswer());
    await p.waitForSelector('.ph-compose',{timeout:5000});
    assert(await h.evaluate(text=>Object.values(JSON.parse(sessionStorage.getItem('sobes:session:v3')).game.icebreakerAnswers).some(a=>a[2]===text),draft));
    await expire();
    await h.clock.fastForward(7000);
    assert(await h.isVisible('[data-grace]'));
    await h.clock.fastForward(3200);
    await h.waitForSelector('.vt-view',{timeout:4000});
    console.log('Late answer accepted immediately, missing answers timed out after ten seconds');
  }finally{await Promise.all([screen.close(),mobile.close(),stranger.close()]);fs.rmSync(profile,{recursive:true,force:true})}
}

async function run(host,phone,url) {
  await open(host,url);
  await host.click('#btn-create-host');
  await host.locator('#btn-copy-link:enabled').waitFor();
  const link=await host.getAttribute('#btn-copy-link','data-url');
  assert.equal(new URL(link).searchParams.has('via'),false,'Expected real PeerJS');
  await host.click('[data-timer="0"]');
  for(let n=0;n<2;n++)await host.click('#btn-add-bot');
  await open(phone,link);
  await phone.fill('#input-join-name',player);
  await phone.tap('#btn-join-game');
  await roster(host);
  await host.click('#btn-start-game:enabled');

  for(let round=1;round<=3;round++){
    for(let i=1;i<=4-round;i++){
      const label=phone.locator('.ph-ice .ph-stripe').filter({hasText:'Разминка '+i+'/'+(4-round)});
      await label.waitFor();
      const input=phone.locator('#ice-input');
      const text=round===1 && i===2 ? draft : 'Я люблю каждое утро писать стихи номер '+i;
      await input.fill(text);
      if(text===draft){
        const prompt=await phone.innerText('.ph-ice h2');
        const identity=await phone.innerText('.pad-head span');
        await phone.reload();
        await label.waitFor();
        await roster(host);
        assert.equal(await phone.innerText('.pad-head span'),identity);
        assert.equal(await phone.innerText('.ph-ice h2'),prompt);
        assert.equal(await input.inputValue(),draft);
        console.log('Phone resumed question 2 with draft and identity');
      }
      if(round===2 && i===1){
        await phone.context().setOffline(true);
        await phone.locator('#retry').waitFor();
        await new Promise(resolve=>setTimeout(resolve,2400));
        await phone.context().setOffline(false);
        await label.waitFor();
        assert.equal(await input.inputValue(),text);
        await roster(host);
        console.log('Offline and online phone retained its draft');
      }
      if(round===1 && i===1){
        // Lose the response acknowledgment during an immediate reload.
        await phone.evaluate(()=>{ document.querySelector('#btn-submit-ice').click(); location.reload(); });
        console.log('Reload immediately after submit');
      }else await phone.tap('#btn-submit-ice:enabled');
    }

    for(let i=1;i<=(round===3?1:2);i++){
      const label=phone.locator('.ph-compose .ph-stripe').filter({hasText:round===3?'Финал':'Вопрос собеседования '+i+'/2'});
      await label.waitFor();
      await phone.tap('#btn-start-for-me');
      if(round===1 && i===2){
        const selection=await words(phone);
        assert.equal(selection.length,3);
        const prompt=await phone.innerText('.ph-compose h2');
        await host.reload();
        await resumeGame(host,phone);
        await host.locator('.stage .roster').waitFor();
        await roster(host);
        await label.waitFor();
        assert.equal(await phone.innerText('.ph-compose h2'),prompt);
        assert.deepEqual(await words(phone),selection);
        console.log('Host recovered during answer 2, phone retained chosen words');
      }
      if(round===3){
        await phone.tap('[data-select-slot=B]');
        await phone.tap('#btn-start-for-me');
        const a=await words(phone,'[data-select-slot=A]');
        const b=await words(phone,'[data-select-slot=B]');
        assert.equal(a.length,3);
        assert.equal(b.length,3);
        await phone.reload();
        await label.waitFor();
        await roster(host);
        await phone.locator('[data-select-slot=B].ph-active').waitFor();
        assert.deepEqual(await words(phone,'[data-select-slot=A]'),a);
        assert.deepEqual(await words(phone,'[data-select-slot=B]'),b);
        console.log('Phone resumed both final phrases and active second slot');
      }
      await phone.tap('#btn-submit-resp:enabled');
    }

    const count=round===3?1:3;
    let ballots=0;
    for(let n=1;n<=count;n++){
      const ballot=phone.locator('.vt-view').filter({hasText:'Голосование '+n+' / '+count});
      await ballot.waitFor();
      const options=ballot.locator('[data-vote-target]');
      if(await options.count()){
        assert.equal(await options.count(),2);
        await options.first().tap();
        ballots++;
      }
      await host.locator('#btn-next-matchup').waitFor();
      await ballot.getByText('Голоса подсчитаны!').waitFor();
      const votes=await host.locator('.vt-paper footer span').allTextContents();
      assert.equal(votes.reduce((sum,v)=>sum+parseInt(v,10),0),round===3?3:1);
      if(round===1&&n===2){
        await host.reload();
        await resumeGame(host,phone);
        await host.waitForSelector('#btn-next-matchup');
        assert.deepEqual(await host.locator('.vt-paper footer span').allTextContents(),votes);
        console.log('Restored tallied matchup without a second payout');
      }
      if(round===1&&n===1){
        // No answering deadline in this room. Results still move on by themselves.
        await ballot.locator('.vt-auto [data-clock]').waitFor();
        await host.locator('.vt-ribbon').filter({hasText:'Голосование 2 / 3'}).waitFor();
      }else await host.click('#btn-next-matchup');
    }
    assert.equal(ballots,1);
    const before=await scores(host);
    assert.deepEqual(await scores(phone),before);
    if(round===1){
      await host.reload();
      await resumeGame(host,phone);
      assert.deepEqual(await scores(host),before);
      console.log('Host recovered identical standings and round gains');
    }
    if(round<3)await host.click('#btn-next-round');
    else await host.locator('#btn-play-again').waitFor();
    console.log('Round',round,'passed with three players and no duplicate votes');
  }
}

(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({channel:'chrome'});
  try{
    const errors=[];
    await closedTabs(browser,process.env.LIVE_SITE || 'http://127.0.0.1:'+server.address().port+'/',errors);
    assert.deepEqual(errors,[]);
    const host=await browser.newPage();
    const phone=await browser.newPage({viewport:{width:375,height:812},isMobile:true,hasTouch:true});
    for(const p of [host,phone]){
      p.setDefaultTimeout(45000);
      p.on('pageerror',err=>errors.push(err.name));
    }
    try{
      await run(host,phone,process.env.LIVE_SITE || 'http://127.0.0.1:'+server.address().port+'/');
      assert.deepEqual(errors,[]);
    }catch(err){
      console.log('Browser error count:',errors.length);
      throw err;
    }
  }finally{await browser.close()}
})().catch(err=>{console.error(err.name,err.stack?.match(/recovery-test.cjs:\d+/)?.[0]);process.exitCode=1}).finally(()=>server.close());
