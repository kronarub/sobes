const assert=require('node:assert/strict');
const {launch,openGame,freeze}=require('./test-support.cjs');
(async()=>{
  const browser=await launch();
  try{
    const p=await browser.newPage({viewport:{width:360,height:740}});
    p.setDefaultTimeout(12000);
    const errors=[];
    if(process.env.TRACE_DIR)await p.context().tracing.start({screenshots:true,snapshots:true});
    p.on('pageerror',err=>errors.push(err.name));
    await freeze(p);
    await openGame(p);
    await p.click('#btn-start-demo');
    await p.click('[data-timer="60"]');
    await p.click('#btn-start-game');
    await p.fill('#ice-input','Никто больше не украдёт мою кружку');
    await p.clock.fastForward(21000);
    await p.click('#btn-pause');
    const frozen=await p.textContent('.paused [data-clock]');
    await p.clock.fastForward(95000);
    await p.reload();
    assert.equal(await p.textContent('.paused [data-clock]'),frozen);
    await p.click('#btn-resume');
    await p.waitForSelector('#ice-input');
    assert.equal(await p.inputValue('#ice-input'),'Никто больше не украдёт мою кружку');
    const left=parseInt(await p.textContent('[data-clock]'));
    assert.equal(left,39);
    console.log('Reload kept demo draft and remaining time');
    await p.clock.fastForward(45000);
    await p.waitForSelector('.ph-compose');
    await p.click('#btn-start-for-me');
    const before=parseInt(await p.textContent('[data-clock]'));
    await p.reload();
    const recovered=await p.textContent('.paused [data-clock]');
    assert.equal(parseInt(recovered),before);
    await p.clock.fastForward(90000);
    assert.equal(await p.textContent('.paused [data-clock]'),recovered);
    await p.click('#btn-resume');
    await p.waitForSelector('.ph-compose');
    assert.equal(await p.locator('[data-tray-idx]').count(),3);
    await p.clock.fastForward(90000);
    await p.waitForSelector('.vt-view');
    await p.click('#btn-pause');
    const voteTime=await p.textContent('.paused [data-clock]');
    await p.clock.fastForward(60000);
    assert.equal(await p.textContent('.paused [data-clock]'),voteTime);
    await p.click('#btn-resume');
    console.log('Warm-up, restored composer and vote stayed frozen beyond each deadline');
    await p.clock.fastForward(32000);
    await p.waitForSelector('#btn-next-matchup');
    const tally=await p.locator('.vt-answer').allTextContents();
    const clock=async()=>parseInt(await p.textContent('[data-clock]'));
    // Reload between ticks. The displayed seconds are rounded up and the
    // browser takes a final millisecond snapshot on pagehide.
    await p.clock.fastForward(3400);
    const revealLeft=await clock();
    assert.equal(revealLeft,5);
    await p.reload();
    await p.waitForSelector('.paused');
    const pausedLeft=await clock();
    assert.equal(pausedLeft,revealLeft,'Reload changed the result countdown from '+revealLeft+' to '+pausedLeft);
    await p.clock.fastForward(60000);
    assert.equal(await clock(),pausedLeft);
    assert.deepEqual(await p.locator('.vt-answer').allTextContents(),tally);
    await p.click('#btn-resume');
    await p.clock.runFor((pausedLeft-1)*1000);
    assert.equal(await clock(),1);
    await p.clock.fastForward(1100);
    await p.locator('.vt-ribbon').filter({hasText:'Голосование 2 / 3'}).waitFor();
    // Skip one reveal, then let the next reveal and standings expire.
    await p.clock.fastForward(31000);
    await p.click('#btn-next-matchup');
    await p.locator('.vt-ribbon').filter({hasText:'Голосование 3 / 3'}).waitFor();
    await p.clock.fastForward(31000);
    await p.waitForSelector('#btn-next-matchup');
    await p.clock.fastForward(8100);
    await p.waitForSelector('#btn-next-round');
    assert.equal(await clock(),12);
    await p.clock.fastForward(4000);
    await p.click('#btn-pause');
    const standings=await p.locator('.vt-score').allTextContents(),boardLeft=await clock();
    assert.equal(standings.length,3);
    await p.clock.fastForward(60000);
    assert.equal(await clock(),boardLeft);
    await p.click('#btn-resume');
    await p.clock.fastForward(boardLeft*1000+100);
    await p.locator('.ph-ice .ph-stripe').filter({hasText:'Раунд 2'}).waitFor();
    for(let round=2;round<=3;round++){
      await p.clock.fastForward(61000);
      await p.waitForSelector('.ph-compose');
      await p.clock.fastForward(81000);
      for(let duel=1;duel<=(round===3?1:3);duel++){
        await p.locator('.vt-ribbon').filter({hasText:'Голосование '+duel+' /'}).waitFor();
        await p.clock.fastForward(31000);
        await p.waitForSelector('#btn-next-matchup');
        await p.clock.fastForward(8100);
      }
      if(round===2){
        await p.waitForSelector('#btn-next-round');
        await p.clock.fastForward(12100);
        await p.locator('.ph-ice .ph-stripe').filter({hasText:'Раунд 3'}).waitFor();
      }
    }
    await p.waitForSelector('#btn-play-again');
    const final=await p.locator('.vt-score').allTextContents();
    await p.clock.fastForward(120000);
    assert.deepEqual(await p.locator('.vt-score').allTextContents(),final);
    assert.equal(await p.locator('[data-clock],#btn-pause').count(),0);
    console.log('Automatic duels, standings, pause, reload, skip and persistent final passed');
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
    await p.click('#btn-mute');
    assert.equal(await p.getAttribute('#btn-mute','aria-pressed'),'false');
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.click('#btn-host-skip');
    await p.locator('[data-bank-id^="q_"]').first().click();
    assert.equal(await p.locator('.ph-tray [data-tray-idx]').count(),1);
    assert.equal(await p.locator('.fx-layer').count(),0);
    await p.click('#btn-submit-resp');
    await p.locator('.ph-stripe').filter({hasText:'2/2'}).waitFor();
    assert.equal(await p.locator('.ph-tray [data-tray-idx]').count(),0);
    assert.equal(await p.getAttribute('#btn-mute','aria-pressed'),'false');
    assert.deepEqual(errors,[]);
    console.log('Storage denied: demo still playable');
  }catch(err){
    if(process.env.TRACE_DIR)await browser.contexts()[0]?.tracing.stop({path:process.env.TRACE_DIR+'/timer.zip'});
    throw err;
  }finally{await browser.close()}
})().catch(err=>{console.error(err.name,err.stack?.match(/timer-test.cjs:\d+/)?.[0],err.name==='AssertionError'?err.message:'');process.exitCode=1});
