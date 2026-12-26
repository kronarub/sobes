set -eu
npm install --no-save --ignore-scripts playwright-core@1.55.0 esbuild@0.25.12 trystero@0.21.0 peerjs@1.5.4 qrcodejs@1.0.0 @fontsource-variable/onest@5
# Trystero 0.21 warms 20 RTCPeerConnections per strategy even in empty
# rooms. Allocate on demand, and allow time for both endpoints to gather
# TURN candidates before pruning an outstanding offer.
node <<'NODE'
const fs=require('node:fs');
const path='node_modules/trystero/src/strategy.js';
let src=fs.readFileSync(path,'utf8');
for(const [before,after] of [
  ['const announceTimeouts = []','const announceTimeouts = [], announced = []'],
  ['          announceIntervals[i]\n        )','          announced[i] ? announceIntervals[i] : 1250\n        )\n        announced[i] = true'],
  ['const poolSize = 20','const poolSize = 0'],
  ['announceIntervals[clientId] * 0.9','Math.max(14000, announceIntervals[clientId] * 0.9)']
]){
  if(src.includes(after))continue;
  if(!src.includes(before))throw Error('Check Trystero strategy before bundling');
  src=src.replace(before,after);
}
fs.writeFileSync(path,src);
// Non-trickle SDP: send once relay candidates are ready instead of waiting
// 5 s per side for every unreachable server. A slow relay still has 5 s.
const peerPath='node_modules/trystero/src/peer.js';
const peer=fs.readFileSync(peerPath,'utf8');
if(!peer.includes('const relayReady =')){
  const start=peer.indexOf('    await Promise.race([');
  const end=peer.indexOf('    return {',start);
  if(start<0||end<0)throw Error('Check Trystero ICE gathering before bundling');
  fs.writeFileSync(peerPath,peer.slice(0,start)+`
    await new Promise(resolve=>{
      let grace;
      const limit=setTimeout(done,iceTimeout);
      function done(){
        clearTimeout(limit); clearTimeout(grace);
        pc.removeEventListener('icecandidate',check);
        pc.removeEventListener(iceStateEvent,check);
        resolve();
      }
      function check(){
        if(pc.iceGatheringState==='complete'||pc.signalingState==='closed')return done();
        const relayReady = pc.localDescription?.sdp.includes(' typ relay');
        if(!grace&&relayReady)grace=setTimeout(done,300);
      }
      pc.addEventListener('icecandidate',check);
      pc.addEventListener(iceStateEvent,check);
      check();
    });
`+peer.slice(end));
}
NODE
echo 'export { joinRoom } from "trystero/mqtt"; export { joinRoom as joinNostr } from "trystero/nostr"' | ./node_modules/.bin/esbuild --bundle --format=esm --minify --outfile=backup.mjs
mkdir -p assets
cp node_modules/peerjs/dist/peerjs.min.js assets/
cp node_modules/qrcodejs/qrcode.min.js assets/
cp node_modules/@fontsource-variable/onest/files/onest-latin-wght-normal.woff2 node_modules/@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2 assets/
for pkg in trystero peerjs qrcodejs @fontsource-variable/onest; do
  for f in node_modules/"$pkg"/LICENSE*; do
    if test -f "$f"; then cp "$f" "assets/$(basename "$pkg")-license.txt"; fi
  done
done
