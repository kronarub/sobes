'use strict';
const {checkBuild}=require('./test-support.cjs');
// MIXED_CHROME=1 node mixed-test.cjs runs all five contexts in Chrome.
const {chromium, firefox, devices} = require('playwright-core');
const assert = require('node:assert/strict');
const site = process.env.MIXED_SITE||'https://kronarub.github.io/sobes/';
const chromeOnly = process.env.MIXED_CHROME === '1';
const names = ['Антон', 'Дарья', 'Максим'];
// Each sentence and every noun/verb in it is unique to one author.
const answers = [
  ['Пингвин бодро красит синие тапочки','Кот украдкой покупает смешные очки','Тюлень старательно изучает старые карты'],
  ['Бухгалтер громко обнимает важный кактус','Директор бережно прячет полосатый галстук','Стажёр уверенно дрессирует зелёный диван'],
  ['Жираф лениво выбирает вкусное печенье','Барсук молча проверяет жёлтую ракету','Ленивец хитро стирает космические носки']
];
const sort = a => [...a].sort();
const number = s => Number(s.replace(/\s/g,''));
const errors=[];
let stage='launch';

async function readQR(host){
  await host.locator('#btn-copy-link:enabled').waitFor();
  await host.locator('#qr-container img:visible,#qr-container canvas:visible').first().waitFor();
  const {PNG}=require('pngjs');
  const jsQR=require('jsqr');
  const img=PNG.sync.read(await host.locator('#qr-container').screenshot());
  const link=jsQR(new Uint8ClampedArray(img.data),img.width,img.height)?.data;
  assert(link);
  const target=new URL(link);
  assert(target.origin+target.pathname===site);
  assert(target.searchParams.get('room')===(await host.innerText('.roomcode')).trim());
  assert(link===await host.getAttribute('#btn-copy-link','data-url'));
  console.log('Decoded QR pixels and verified room and invitation');
  return link;
}

async function scoreboard(page){
  await page.locator('.vt-ranking .vt-score').nth(2).waitFor();
  const result=await page.locator('.vt-line').evaluateAll(lines=>lines.map(line=>({
    name:line.querySelector('.vt-who strong').textContent.replace(/ \(ты\)$/,''),
    score:line.querySelector('.vt-score').textContent,
    rank:Number(line.querySelector('.vt-rank').textContent),
    gain:line.querySelector('.vt-gain')?.textContent
  })));
  assert.deepEqual(sort(result.map(row=>row.name)),sort(names));
  return result.map(({name,score,gain,rank})=>({name,rank,score:number(score),gain:gain?number(gain):null}));
}

async function play(host,players,viewer){
  const all=[host,...players];
  const activate=(i,element)=>i===1?element.tap():element.click();
  stage='host and QR';
  await host.goto(site+'?build='+(process.env.GITHUB_SHA||Date.now()));
  await checkBuild(host);
  await host.click('#btn-create-host');
  await host.click('[data-timer="0"]');
  const link=await readQR(host);
  await Promise.all(players.map(async (page,i)=>{
    await page.goto(link);
    await checkBuild(page);
    await page.fill('#input-join-name',names[i]);
    await activate(i,page.locator('#btn-join-game'));
  }));
  stage='verify four independent rosters';
  for(const page of all){
    const people=page.locator('.roster .person b');
    await people.nth(2).waitFor();
    assert.deepEqual(sort(await people.allTextContents()),sort(names));
  }
  assert.equal(await host.locator('[data-kick]').count(),3);
  assert.equal(new Set(await host.locator('[data-kick]').evaluateAll(nodes=>nodes.map(n=>n.dataset.kick))).size,3);
  console.log('Three distinct players connected without bots');
  await host.click('#btn-start-game:enabled');
  stage='late spectator over WebRTC';
  const watchLink=await host.getAttribute('#copy-watch','data-url');
  assert.equal(new URL(watchLink).searchParams.get('watch'),'1');
  await viewer.goto(watchLink);
  await checkBuild(viewer);
  await viewer.locator('#leave-watch').waitFor();
  assert.equal(await viewer.locator('.roster .person').count(),3);
  assert.equal(await viewer.locator('#app-root button:not(#leave-watch),#app-root input').count(),0);
  all.push(viewer);
  console.log('Read-only spectator connected after start');
  const totals=new Map(names.map(name=>[name,0]));
  for(let round=1;round<=3;round++){
    const gains=new Map(names.map(name=>[name,0]));
    const add=(name,points)=>gains.set(name,gains.get(name)+points);
    // Wait for each submission to advance so broadcasts cannot race the next input.
    for(let turn=0;turn<4-round;turn++){
      for(const [i,page] of players.entries()){
        stage='warm-up '+(turn+1)+', player '+(i+1);
        const label=page.locator('.ph-ice .ph-stripe').filter({hasText:'Разминка '+(turn+1)+'/'+(4-round)});
        await label.waitFor();
        const input=page.locator('#ice-input');
        const send=page.locator('#btn-submit-ice');
        if(!turn){
          await input.fill('Здесь только четыре слова');
          assert(await send.isDisabled());
        }
        await input.fill(answers[i][turn]);
        await activate(i,send);
        await label.waitFor({state:'hidden'});
      }
    }

    if(round<3){
      const submissions=[];
      for(let turn=0;turn<2;turn++){
        for(const [i,page] of players.entries()){
          stage='word bank '+(turn+1)+', player '+(i+1);
          const label=page.locator('.ph-compose .ph-stripe').filter({hasText:'Вопрос собеседования '+(turn+1)+'/2'});
          await label.waitFor();
          const prompt=await page.textContent('.ph-compose h2');
          const bank=await page.locator('#word-bank [data-bank-id]').evaluateAll(nodes=>nodes.map(n=>({
            text:n.textContent,author:n.title,id:n.dataset.bankId
          })));
          const others=names.filter(name=>name!==names[i]);
          assert.deepEqual(sort(new Set(bank.map(w=>w.author))),sort(others));
          assert.equal(new Set(bank.map(w=>w.id)).size,bank.length);
          const selected=[];
          for(const author of others){
            const available=bank.filter(w=>w.author===author);
            const match=answers[names.indexOf(author)].find(sentence=>
              sort(sentence.toLowerCase().split(' ')).join(' ')===sort(available.map(w=>w.text)).join(' '));
            assert(match);
            // Select a noun and a verb from different authors, reversing order on question 2.
            const word=match.toLowerCase().split(' ')[selected.length===turn?0:2];
            const chip=page.locator('#word-bank [data-bank-id][title="'+author+'"]').filter({hasText:new RegExp('^'+word+'$')});
            await activate(i,chip);
            selected.push(word);
          }
          assert.deepEqual(await page.locator('.ph-tray [data-tray-idx]').allTextContents(),selected);
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
          submissions.push({prompt,name:names[i],text:selected.join(' ')});
          await activate(i,page.locator('#btn-submit-resp:enabled'));
          await label.waitFor({state:'hidden'});
        }
      }
      console.log('Six two-author submissions verified');
      const eligible=new Set(),duels=new Set();
      // Each player earns four royalties and two all-author bonuses before votes.
      for(const name of names)add(name,round===1?4*40+2*150:4*60+2*200);
      for(let n=1;n<=3;n++){
        stage='duel '+n;
        for(const page of all)await page.locator('.vt-ribbon').filter({hasText:'Голосование '+n+' / 3'}).waitFor();
        const prompt=await host.textContent('.vt-question');
        assert(!duels.has(prompt));
        duels.add(prompt);
        const pair=submissions.filter(s=>s.prompt===prompt);
        assert.equal(new Set(pair.map(s=>s.name)).size,2);
        const texts=await host.locator('.vt-answer p').allTextContents();
        assert.deepEqual(sort(texts),sort(pair.map(s=>s.text)));
        assert.deepEqual(await viewer.locator('.vt-answer p').allTextContents(),texts);
        assert.equal(await viewer.locator('[data-vote-target],#btn-force-tally,#btn-pause').count(),0);
        const voter=names.findIndex(name=>!pair.some(s=>s.name===name));
        assert(voter>=0&&!eligible.has(voter));
        eligible.add(voter);
        for(const [i,page] of players.entries()){
          assert.deepEqual(await page.locator('.vt-answer p').allTextContents(),texts);
          assert.equal(await page.locator('[data-vote-target]').count(),i===voter?2:0);
        }
        await activate(voter,players[voter].locator('[data-vote-target]').first());
        for(const page of all){
          await page.getByText('Голоса подсчитаны!',{exact:true}).waitFor();
          assert.equal(await page.locator('[data-vote-target]').count(),0);
          assert.deepEqual((await page.locator('.vt-paper footer span').allTextContents()).map(s=>parseInt(s,10)),[1,0]);
        }
        const revealed=(await host.locator('.vt-paper header strong').allTextContents()).map(label=>names.find(name=>label.endsWith(' '+name)));
        assert.deepEqual(sort(revealed),sort(pair.map(s=>s.name)));
        revealed.forEach((name,index)=>assert(pair.some(s=>s.name===name&&s.text===texts[index])));
        add(revealed[0],round===1?200:300);
      }
    }else{
      stage='two-part final';
      for(const [i,page] of players.entries()){
        await page.locator('.ph-compose').waitFor();
        const others=names.filter(name=>name!==names[i]);
        for(const slot of ['A','B']){
          if(slot==='B')await activate(i,page.locator('[data-select-slot=B] .ph-prefix'));
          for(const author of others){
            await activate(i,page.locator('#word-bank [title="'+author+'"]').first());
          }
          assert.equal(await page.locator('[data-select-slot='+slot+'] [data-tray-idx]').count(),2);
        }
        // Both halves repeat the same tile from each donor.
        for(const author of others)add(author,80);
        add(names[i],250);
        await activate(i,page.locator('#btn-submit-resp:enabled'));
        await page.locator('.ph-compose').waitFor({state:'hidden'});
      }
      for(const [i,page] of players.entries()){
        await page.locator('[data-vote-target]').nth(1).waitFor();
        await activate(i,page.locator('[data-vote-target]').first());
      }
      for(const page of all){
        await page.getByText('Голоса подсчитаны!',{exact:true}).waitFor();
        const votes=await page.locator('.vt-paper footer span').allTextContents();
        assert.deepEqual(votes.map(s=>parseInt(s,10)),[2,1,0]);
      }
      const revealed=(await host.locator('.vt-paper header strong').allTextContents()).map(label=>names.find(n=>label.endsWith(' '+n)));
      assert.deepEqual(sort(revealed),sort(names));
      add(revealed[0],900);
      add(revealed[1],450);
    }
    stage='scores '+round;
    const board=await scoreboard(host);
    for(const name of names)totals.set(name,totals.get(name)+gains.get(name));
    for(const row of board){
      assert.equal(row.score,totals.get(row.name));
      assert.equal(row.gain,round===3?null:gains.get(row.name));
      assert.equal(row.rank,1+[...totals.values()].filter(v=>v>row.score).length);
    }
    assert.deepEqual(board.map(r=>r.score),[...totals.values()].sort((a,b)=>b-a));
    for(const page of [...players,viewer])assert.deepEqual(await scoreboard(page),board);
    assert.equal(await viewer.locator('#btn-play-again,#btn-next-round,#btn-pause').count(),0);
    assert.deepEqual(errors,[]);
    console.log('Round',round,'exact points and rankings verified across five screens');
  }
}

(async()=>{
  const browsers=[];
  try{
    const chrome=await chromium.launch({channel:'chrome'});
    browsers.push(chrome);
    const third=chromeOnly?chrome:await firefox.launch();
    if(!chromeOnly)browsers.push(third);
    const [host,viewer,...players]=await Promise.all([
      chrome.newPage(),
      chrome.newPage(),chrome.newPage(),
      chrome.newPage({...devices['Pixel 7']}),
      third.newPage({viewport:{width:375,height:812},hasTouch:true})
    ]);
    for(const [i,page] of [host,...players,viewer].entries()){
      page.setDefaultTimeout(45000);
      page.on('pageerror',()=>errors.push(i));
    }
    console.log('Chrome host, Chrome, Chrome Android emulation and',chromeOnly?'Chrome narrow':'Firefox narrow');
    await play(host,players,viewer);
  }finally{await Promise.all(browsers.map(b=>b.close()))}
})().catch(err=>{
  // Browser error messages can include invitation URLs and third-party keys.
  const line=err.stack?.match(/mixed-test\.cjs:(\d+)/)?.[1];
  console.error('Failed at',stage,'line',line||'-',err.name,'page error indexes',errors);
  process.exitCode=1;
});
