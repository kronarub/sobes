const assert=require('node:assert/strict');
const {launch,openGame,freeze}=require('./test-support.cjs');
const axe=require('axe-core');

async function demo(p,seconds){
  await openGame(p);
  await p.click('#btn-start-demo');
  await p.click('[data-timer="'+seconds+'"]');
  await p.click('#btn-start-game');
  await p.locator('#ice-input').waitFor();
}

async function motionSettings(p){
  await p.emulateMedia({reducedMotion:'reduce'});
  await openGame(p);
  const cue=p.locator('.cue-file');
  await p.click('#btn-motion');
  assert(await p.isDisabled('#preview-motion'));
  await p.check('#motion-dialog [value=on]');
  await p.click('#preview-motion');
  await p.waitForFunction(()=>{
    const folder=document.querySelector('.cue-file .folder');
    if(!folder)return false;
    const rect=folder.getBoundingClientRect();
    return rect.left>0&&rect.right<innerWidth&&folder.getAnimations().some(a=>a.playState==='running');
  });
  assert.equal(await cue.locator('strong').textContent(),'Разминка');
  await cue.waitFor({state:'detached'});
  await p.reload();
  assert.equal(await p.getAttribute('html','data-motion'),'on');
  await p.click('#btn-start-demo');
  await p.click('#btn-start-game');
  await cue.getByText('Разминка').waitFor();
  await p.click('#btn-host-skip');
  await cue.getByText('Сборка фраз').waitFor();
  await p.click('#btn-motion');
  await p.check('#motion-dialog [value=off]');
  await p.click('#motion-dialog form button');
  await p.click('#btn-host-skip');
  assert.equal(await cue.count(),0);
}

async function automatic(p,seconds){
  await freeze(p);
  const motion=seconds===60;
  await p.emulateMedia({reducedMotion:motion?'no-preference':'reduce'});
  await demo(p,seconds);
  const expect=async(selector,message)=>assert.equal(await p.locator(selector).count(),1,message||selector);
  const deadline=async (selector,length)=>{
    await expect(selector);
    assert.equal(await p.textContent('[data-clock]'),length+'с');
    await p.clock.runFor(length*1000-1);
    await expect(selector,'Early transition from '+selector);
    assert.equal(await p.textContent('[data-clock]'),'1с');
    await p.clock.runFor(1);
    assert.equal(await p.locator(selector).count(),0,'Late transition from '+selector);
  };
  for(let round=1;round<=3;round++){
    await expect('#ice-input');
    assert.match(await p.textContent('.ph-stripe'),new RegExp('Раунд '+round));
    assert.equal(await p.textContent('[data-clock]'),seconds+'с');
    await p.clock.fastForward(seconds*1000);
    await expect('.ph-compose');
    await p.clock.fastForward((seconds+20)*1000);
    for(let i=1;i<=(round===3?1:3);i++){
      assert.match(await p.textContent('.vt-ribbon'),new RegExp('Голосование '+i+' /'));
      await p.clock.fastForward(30000);
      await deadline('#btn-next-matchup',8);
    }
    if(round<3)await deadline('#btn-next-round',12);
  }
  await expect('#btn-play-again');
  const pieces=await p.locator('.fx-layer i').count();
  assert(motion?pieces>0:pieces===0,'Unexpected final confetti count '+pieces);
  assert.equal(await p.locator('.fx-layer').count(),motion?1:0);
  const scores=await p.locator('.vt-score').allTextContents();
  assert.equal(scores.length,3);
  const values=scores.map(s=>Number(s.replace(/\s/g,'')));
  assert.deepEqual(values,values.slice().sort((a,b)=>b-a));
  await p.clock.fastForward(120000);
  assert.equal(await p.locator('.fx-layer').count(),0);
  assert.deepEqual(await p.locator('.vt-score').allTextContents(),scores);
  await p.click('#btn-play-again');
  await expect('#ice-input');
  await p.clock.fastForward(seconds*1000);
  const players=await p.evaluate(()=>JSON.parse(sessionStorage.getItem('sobes:session:v3')).game.players);
  assert.equal(players.length,3);
  assert(players.every(x=>x.score===0&&x.royaltyTotal===0));
}

async function keyboard(p){
  await freeze(p);
  await p.emulateMedia({reducedMotion:'reduce'});
  await demo(p,0);
  await p.clock.fastForward(300000);
  const input=p.locator('#ice-input');
  await input.fill('один два три четыре');
  assert(await p.isDisabled('#btn-submit-ice'));
  await input.fill('один два три четыре пять 😅 ² √ > <');
  await input.press('Enter');
  assert.equal(await input.inputValue(),'один два три четыре пять    > <');
  assert(await p.isEnabled('#btn-submit-ice'));
  for(const size of [299,300,301]){
    await input.fill('один два три четыре '.padEnd(size,'а'));
    assert.equal((await input.inputValue()).length,Math.min(300,size));
  }
  await p.click('#btn-host-skip');
  await p.clock.fastForward(300000);
  const chips=p.locator('#word-bank button');
  const key=await chips.first().getAttribute('data-bank-id');
  await chips.first().focus();
  for(let i=1;i<=10;i++){
    await p.keyboard.press('Enter');
    assert.equal(await p.locator('[data-tray-idx]').count(),i);
    if(i<10)assert.equal(await p.evaluate(()=>document.activeElement.dataset.bankId),key);
  }
  assert(await chips.first().isDisabled());
  assert.equal(await p.locator('.fx-layer').count(),0);
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  // No input deadline, but both kinds of result still advance on their own.
  await p.click('#btn-host-skip');
  for(let i=1;i<=3;i++){
    await p.clock.fastForward(1000);
    if(await p.locator('#btn-force-tally').count())await p.click('#btn-force-tally');
    await p.locator('#btn-next-matchup').waitFor();
    await p.clock.fastForward(8000);
  }
  await p.locator('#btn-next-round').waitFor();
  await p.clock.fastForward(12000);
  assert.match(await p.textContent('.ph-stripe'),/Раунд 2/);
}

// Tap the output bus without rerouting it. Count scheduled sources and
// sample the final waveform, so silent/disconnected cues cannot pass.
function audioProbe(){
  const connect=AudioNode.prototype.connect;
  window.started=0;
  AudioNode.prototype.connect=function(destination,...args){
    if(destination===this.context.destination){
      const analyser=this.context.createAnalyser();
      analyser.fftSize=8192;
      connect.call(this,analyser);
      window.meter=analyser;
      window.peak=()=>{
        const samples=new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(samples);
        return samples.some(v=>Math.abs(v)>.0005);
      };
    }
    return connect.call(this,destination,...args);
  };
  for(const type of [AudioBufferSourceNode,OscillatorNode]){
    const start=type.prototype.start;
    type.prototype.start=function(...args){
      window.started++;
      return start.apply(this,args);
    };
  }
  const animate=Element.prototype.animate;
  window.flights=0;
  Element.prototype.animate=function(...args){
    if(this.matches('.fx-layer button'))window.flights++;
    return animate.apply(this,args);
  };
}
async function effects(p){
  await p.addInitScript(audioProbe);
  await demo(p,0);
  await p.click('#btn-host-skip');
  const chip=p.locator('#word-bank button').first();
  await chip.waitFor();
  await p.waitForFunction(()=>window.meter?.context.state==='running');
  await p.waitForFunction(()=>!window.peak());
  const count=()=>p.evaluate(()=>window.started);
  const start=await count();
  await chip.click();
  assert(await count()>start,'Adding a word scheduled no sound');
  await p.waitForFunction(()=>window.peak());
  assert.equal(await p.evaluate(()=>window.flights),1);
  await p.locator('.fx-layer').waitFor({state:'detached'});
  await p.click('#btn-mute');
  await p.waitForFunction(()=>!window.peak());
  const before=await count();
  await chip.click();
  await p.locator('.fx-layer').waitFor({state:'detached'});
  assert.equal(await count(),before,'Muted action scheduled sound');
  assert.equal(await p.evaluate(()=>window.peak()),false);
  await p.click('#btn-mute');
  await p.waitForFunction(()=>window.peak());
  assert(await count()>before);
  assert.equal(await p.locator('[data-tray-idx]').count(),2);
}

async function accessibility(p){
  await p.emulateMedia({reducedMotion:'reduce'});
  await openGame(p);
  await p.addScriptTag({content:axe.source});
  const scan=async stage=>{
    await p.evaluate(()=>document.fonts.ready);
    const result=await p.evaluate(async()=>{
      const a=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
      return a.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]);
    });
    assert.deepEqual(result,[],stage+' accessibility: '+JSON.stringify(result));
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),stage+' overflow');
  };
  await scan('landing');
  await p.click('#btn-start-demo');
  await p.click('[data-timer="0"]');
  await scan('lobby');
  await p.click('#btn-start-game');
  await scan('warmup');
  await p.click('#btn-host-skip');
  await scan('composer');
}

(async()=>{
  const browser=await launch();
  async function run(name,fn,width=360){
    const p=await browser.newPage({viewport:{width,height:780}});
    const errors=[];
    p.on('pageerror',err=>errors.push(err.message));
    p.setDefaultTimeout(7500);
    const trace=process.env.TRACE_DIR;
    try{
      if(trace)await p.context().tracing.start({screenshots:true,snapshots:true});
      await fn(p);
      assert.deepEqual(errors,[]);
      console.log('Passed',name);
    }catch(err){
      console.error('Failed',name,errors);
      if(trace)await p.context().tracing.stop({path:trace+'/'+name+'.zip'});
      throw err;
    }finally{await p.context().close()}
  }
  try{
    await run('keyboard',keyboard,320);
    if(process.env.TEST_ENGINE==='webkit')return;
    await run('motion-settings',motionSettings,320);
    await run('effects',effects);
    for(const seconds of [60,90,120])await run('automatic-'+seconds,p=>automatic(p,seconds));
    await run('accessibility',accessibility);
  }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
