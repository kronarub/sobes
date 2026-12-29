// Compare synthetic scores on two runners. Never log invitations or keys.
const {chromium,devices}=require('playwright-core');
const fs=require('node:fs');
const {PNG}=require('pngjs');
const jsQR=require('jsqr');
const assert=require('node:assert/strict');
const site='https://kronarub.github.io/sobes/';
const {checkBuild}=require('./test-support.cjs');
async function saveBoard(p,file){
  // Pause controls and standings are siblings. Snapshot them together before
  // the host sees the ACK and closes the data channel.
  const snapshot=await p.waitForFunction(paused=>{
    if(paused&&!document.querySelector('.paused.result-pause'))return false;
    const lines=[...document.querySelectorAll('.vt-ranking .vt-line')];
    if(!lines.length)return false;
    return lines.map(line=>[
      line.querySelector('.vt-who strong').textContent.replace(/ \(ты\)$/,''),
      line.querySelector('.vt-rank').textContent,
      line.querySelector('.vt-score').textContent,
      line.querySelector('.vt-gain').textContent
    ]);
  },!hosting);
  const board=await snapshot.jsonValue();
  assert.equal(board.length,3);
  fs.writeFileSync(file,JSON.stringify(board));
}
const hosting=process.argv[2]==='host';
let step='open';
async function host(p){
  await p.goto(site+'?build='+process.env.GITHUB_SHA);
  await checkBuild(p);
  await p.click('#btn-create-host');
  await p.click('[data-timer="0"]');
  await p.click('#btn-add-bot');
  await p.click('#btn-add-bot');
  await p.waitForSelector('#btn-copy-link:enabled');
  step='QR';
  const image=PNG.sync.read(await p.locator('#qr-container').screenshot());
  const link=jsQR(new Uint8ClampedArray(image.data),image.width,image.height)?.data;
  assert(link&&link===await p.getAttribute('#btn-copy-link','data-url'));
  assert(!new URL(link).hash);
  fs.writeFileSync('invite.tmp',link);
  fs.renameSync('invite.tmp','invite.txt');
  step='remote controller';
  await p.click('#btn-start-game:enabled',{timeout:140000});
  console.log('Remote controller joined via a scanned QR');
  step='warm up';
}
async function runHost(p){
  await host(p);
  step='remote responses';
  for(let i=1;i<=3;i++){
    const duel=p.locator('.vt-view').filter({hasText:'Голосование '+i+' / 3'});
    await duel.waitFor();
    await duel.locator('#btn-next-matchup').waitFor();
    const counts=await duel.locator('article footer span').allTextContents();
    assert.equal(counts.reduce((sum,c)=>sum+parseInt(c,10),0),1);
    await duel.locator('#btn-next-matchup').click();
    step='duel '+i;
  }
  await p.waitForSelector('#btn-next-round');
  await p.getByText('Пульт 2',{exact:true}).waitFor();
  console.log('All three duels tallied once');
  await saveBoard(p,'host-result.json');
  await p.click('#btn-pause');
  await p.waitForSelector('[data-sync=ok]');
}
async function phone(p){
  const u=new URL(fs.readFileSync('invite.txt','utf8').trim());
  assert.equal(u.origin+u.pathname,site);
  assert(/^[A-Z0-9]{4}$/.test(u.searchParams.get('room')));
  await p.goto(u.href);
  await checkBuild(p);
  await p.fill('#input-join-name','Пульт 2');
  await p.tap('#btn-join-game');
  step='join remote host';
  for(let i=1;i<=3;i++){
    await p.locator('.ph-stripe').filter({hasText:'Разминка '+i+'/3'}).waitFor();
    step='warm up '+i;
    await p.fill('#ice-input','Сегодня робот приготовил вкусный салат номер '+i);
    if(i===2){
      await p.reload();
      await p.waitForSelector('#ice-input');
      assert((await p.inputValue('#ice-input')).endsWith('номер 2'));
      console.log('Remote reconnection and draft checked');
    }
    await p.tap('#btn-submit-ice');
  }
  for(let i=1;i<=2;i++){
    step='compose '+i;
    await p.locator('.ph-stripe').filter({hasText:'Вопрос собеседования '+i+'/2'}).waitFor();
    await p.tap('#btn-start-for-me');
    await p.tap('#btn-submit-resp');
  }
  step='vote';
  await p.locator('[data-vote-target]').first().tap();
  step='paused standings';
  await saveBoard(p,'phone-result.json');
  console.log('Remote answers, vote and results received');
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome'});
  try{
    const p=await browser.newPage(hosting?{}:{...devices['Pixel 7']});
    p.setDefaultTimeout(45000);
    await (hosting?runHost:phone)(p);
  }finally{await browser.close()}
})().catch(err=>{console.error('Failed at',step,err.name,err.stack?.match(/remote-test.cjs:\d+/)?.[0]);process.exitCode=1});
