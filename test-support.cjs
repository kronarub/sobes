const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium,webkit}=require('playwright-core');

async function launch(){
  const executablePath=process.env.CHROME_BIN;
  const browser=process.env.TEST_ENGINE==='webkit'?await webkit.launch():
    await chromium.launch(executablePath?{executablePath}:{channel:'chrome'});
  console.log(browser.browserType().name(),browser.version(),'Node',process.version);
  return browser;
}

async function checkBuild(page){
  const sha=process.env.GITHUB_SHA;
  if(sha)assert.equal(await page.textContent('#build-id'),sha.slice(0,8),'Unexpected game build');
}

async function openGame(page){
  const {LIVE_SITE,TEST_DIR}=process.env;
  if(!LIVE_SITE)await page.route(/^https?:/,route=>route.abort());
  await page.goto(LIVE_SITE||pathToFileURL(path.resolve(TEST_DIR||'.','index.html')).href);
  if(LIVE_SITE||TEST_DIR)await checkBuild(page);
}

async function freeze(page){
  // Stop before navigating so actions and assertions consume no game time.
  const start=Date.UTC(2026,0,1);
  await page.clock.install({time:new Date(start)});
  await page.clock.pauseAt(new Date(start+60000));
}
module.exports={launch,checkBuild,openGame,freeze};
