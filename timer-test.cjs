const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({channel:'chrome'});
  try{
    const p=await browser.newPage({viewport:{width:360,height:740}});
    p.setDefaultTimeout(12000);
    const errors=[];
    p.on('pageerror',err=>errors.push(err.name));
    const url=process.env.LIVE_SITE||require('node:url').pathToFileURL(path.resolve('index.html')).href;
    await p.clock.install();
    await p.goto(url);
    await p.click('#btn-start-demo');
    await p.click('[data-timer="60"]');
    await p.click('#btn-start-game');
    await p.fill('#ice-input','Никто больше не украдёт мою кружку');
    await p.clock.fastForward(21000);
    await p.reload();
    await p.waitForSelector('#ice-input');
    assert.equal(await p.inputValue('#ice-input'),'Никто больше не украдёт мою кружку');
    const left=parseInt(await p.innerText('[data-clock]'));
    assert(left>0&&left<=40);
    console.log('Reload kept demo draft and remaining time');
    await p.clock.fastForward(45000);
    await p.waitForSelector('.ph-compose');
    await p.click('#btn-start-for-me');
    await p.reload();
    await p.waitForSelector('.ph-compose');
    assert.equal(await p.locator('[data-tray-idx]').count(),3);
    await p.clock.fastForward(90000);
    await p.waitForSelector('.vt-view');
    await p.clock.fastForward(32000);
    await p.waitForSelector('#btn-next-matchup');
    const tally=await p.locator('.vt-answer').allTextContents();
    await p.reload();
    await p.waitForSelector('#btn-next-matchup');
    assert.deepEqual(await p.locator('.vt-answer').allTextContents(),tally);
    console.log('Expired timers advanced stages and preserved the result');
    p.once('dialog',d=>d.accept());
    await p.click('#btn-home-nav');
    await p.waitForSelector('#btn-start-demo');
    await p.reload();
    await p.waitForSelector('#btn-create-host');
    console.log('Explicit exit did not resurrect a session');
    assert.equal(await p.locator('[data-resume]').count(),0);
    await p.addInitScript(()=>{
      for(const key of ['sessionStorage','localStorage'])
        Object.defineProperty(window,key,{get(){throw new DOMException('Denied','SecurityError')}});
    });
    await p.reload();
    await p.click('#btn-start-demo');
    await p.click('#btn-start-game');
    await p.waitForSelector('#ice-input');
    assert.deepEqual(errors,[]);
    console.log('Storage denied: demo still playable');
  }finally{await browser.close()}
})().catch(err=>{console.error(err.name,err.stack?.match(/timer-test.cjs:\d+/)?.[0]);process.exitCode=1});
