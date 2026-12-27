set -eu
npm ci --ignore-scripts --no-audit --no-fund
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
  if(src.split(before).length!==2)throw Error('Check Trystero strategy before bundling');
  src=src.replace(before,after);
}
// Several broker announcements may arrive in the same tick when a phone
// wakes. Reserve work before awaiting ICE, per peer and relay.
if(!src.includes('const gatheringOffers =')){
  const start=src.indexOf('        if (pendingOffers[peerId]?.[clientId])');
  const end=src.indexOf('        pendingOffers[peerId] ||= []',start);
  if(start<0||end<0)throw Error('Check Trystero announcements before bundling');
  src=src.slice(0,start)+`
        const slot = JSON.stringify([peerId,clientId])
        if (pendingOffers[peerId]?.[clientId] || gatheringOffers.has(slot)) return
        gatheringOffers.add(slot)
        let result
        try {
          result = await all([getOffers(1), sha1(topicPath(rootTopicPlaintext,peerId))])
        } finally {
          gatheringOffers.delete(slot)
        }
        const [[{peer,offer}],topic] = result
        if (retired || connectedPeers[peerId]) {peer.destroy();return}
`+src.slice(end)
  src=src.replace('const pendingOffers = {}','const pendingOffers = {}; const gatheringOffers = new Set(); let retired = false')
    .replace('delete occupiedRooms[appId][roomId]', 'retired = true; delete occupiedRooms[appId][roomId]')
    .replace('if (peerId === selfId || connectedPeers[peerId])','if (retired || peerId === selfId || connectedPeers[peerId])')
  for(const marker of ['let retired = false','retired = true','if (retired || peerId === selfId || connectedPeers[peerId])']){
    if(src.split(marker).length!==2)throw Error('Check room cleanup patch: '+marker);
  }
}
fs.writeFileSync(path,src);
// Non-trickle SDP: send once relay candidates are ready instead of waiting
// 5 s per side for every unreachable server. A slow relay still has 5 s.
const peerPath='node_modules/trystero/src/peer.js';
// Firefox can report disconnected for a fraction of a second while the
// existing data channel is still open. Only retire it if the gap persists.
let peer=fs.readFileSync(peerPath,'utf8');
if(!peer.includes('let disconnectGrace')){
  const start=peer.indexOf('  pc.onconnectionstatechange =');
  const end=peer.indexOf('  pc.ontrack =',start);
  if(start<0||end<0)throw Error('Check Trystero lifecycle before bundling');
  peer=peer.slice(0,start)+`
  let disconnectGrace
  pc.onconnectionstatechange = () => {
    clearTimeout(disconnectGrace)
    if (pc.connectionState === 'disconnected') {
      disconnectGrace = setTimeout(() => {
        if (pc.connectionState === 'disconnected') {handlers.close?.(); pc.close()}
      }, 5000)
    } else if (['failed', 'closed'].includes(pc.connectionState)) {
      handlers.close?.()
    }
  }

`+peer.slice(end);
  fs.writeFileSync(peerPath,peer);
}
// An old channel can fail after a new one has taken the same peer ID.
const roomPath='node_modules/trystero/src/room.js';
let room=fs.readFileSync(roomPath,'utf8');
for(const [before,after] of [
  ['close: () => exitPeer(id)','close: () => peerMap[id] === peer && exitPeer(id)'],
  ['error: () => exitPeer(id)','error: () => peerMap[id] === peer && exitPeer(id)'],
  ['data: d => handleData(id, d)','data: d => peerMap[id] === peer && handleData(id, d)']
]){
  if(room.includes(after))continue;
  if(room.split(before).length!==2)throw Error('Check Trystero room callbacks before bundling');
  room=room.replace(before,after);
}
fs.writeFileSync(roomPath,room);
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
