const assert = require('node:assert/strict');
const html = require('node:fs').readFileSync('index.html','utf8');
const script = html.split('<script>').pop().split('</script>')[0];
function run(){
  render=showToast=()=>{};
  appState.timerSeconds=0;
  appState.peerStatus='ready';
  appState.mode='host';
  for(let n=3;n<=10;n++){
    resetGameToLobby();
    const g=appState.game;
    const peers=Array.from({length:n},(_,i)=>({peer:'peer'+i,playerId:null}));
    peers.forEach((conn,i)=>handleHostIncoming(conn,{type:'JOIN',playerId:'pl_100000'+i,name:'Test'+i,key:'k'.repeat(32)}));
    assert.equal(g.players.length,n);
    for(let round=1;round<=3;round++){
      startRound(round);
      function checkLocked(){
        for(const playerId of ['pl_unknown1',peers[0].playerId]){
          let refused=false;
          const stranger={peer:'other',send(msg){refused=msg.type==='REJECT'}};
          handleHostIncoming(stranger,{type:'JOIN',playerId,name:'Test0',key:'z'.repeat(32)});
          assert(refused&&!stranger.playerId);
          assert.equal(g.players.length,n);
          assert.equal(g.players[0].connId,peers[0].peer);
        }
      }
      checkLocked();
      const send=(conn,data)=>handleHostIncoming(conn,{round,...data});
      if(round===1){
        const c=peers[0],player=g.players[0],messages=[];
        c.open=true;c.send=m=>messages.push(m);
        clientConns[c.peer]=c;
        freezeStage('manual');
        broadcastState();
        const revision=g.revision;
        const ack={type:'STATE_ACK',revision,paused:true};
        handleHostIncoming(c,{...ack,revision:revision-1});
        handleHostIncoming(c,{...ack,paused:false});
        assert.equal(pauseStatus(player),'waiting');
        messages.length=0;
        handleHostIncoming(c,{type:'PING',revision:revision-1,paused:false});
        assert.deepEqual(messages.map(m=>m.type),['PONG','STATE_SYNC']);
        assert.equal(messages[1].payload.revision,revision);
        assert.equal(messages[1].payload.paused,true);
        assert.deepEqual(messages[1].payload.myPrompts,g.icebreakerPrompts[player.id]);
        handleHostIncoming(c,ack);
        assert.equal(pauseStatus(player),'ok');
        c.confirmedAt-=16000;
        assert.equal(pauseStatus(player),'waiting');
        messages.length=0;
        handleHostIncoming(c,{...ack,type:'PING'});
        assert.deepEqual(messages.map(m=>m.type),['PONG']);
        assert.equal(pauseStatus(player),'ok');
        continueStage();
        freezeStage('manual');broadcastState();
        handleHostIncoming(c,ack);
        assert.equal(pauseStatus(player),'waiting');
        delete clientConns[c.peer];
        assert.equal(pauseStatus(player),'offline');
        continueStage();
      }
      function pausedSend(conn,msg){
        freezeStage('manual');
        assert.equal(buildPersonalizedPayload(conn.playerId).paused,true);
        const snapshot=JSON.stringify(g);
        send(conn,msg);
        assert.equal(JSON.stringify(g),snapshot);
        continueStage();
        assert(!g.paused);
      }
      assert.equal(cleanAnswer('😅👩🏽‍💻❤️1️⃣²√³①'),'');
      assert.equal(cleanAnswer('Ёж < 3, а 5 > 2!'),'Ёж < 3, а 5 > 2!');
      const sample='шо ты лысый, плаки плаки?';
      assert.equal(countWords(sample),5);
      assert.deepEqual(tokenizeRussian(sample),['шо','ты','лысый',',','плаки','плаки','?']);
      assert.equal(phrase(tokenizeRussian(sample).map(text=>({text}))),sample);
      pausedSend(peers[0],{type:'SUBMIT_ICEBREAKER',slot:0,text:'мой кот купил себе завод'});
      for(const conn of peers){
        for(const extra of ['😅','²','√'])send(conn,{type:'SUBMIT_ICEBREAKER',slot:0,text:sample+extra});
        send(conn,{type:'SUBMIT_ICEBREAKER',slot:0,text:'один два три четыре !'});
        assert.equal(g.icebreakerAnswers[conn.playerId].length,0);
        for(let slot=0;slot<4-round;slot++)
          send(conn,{type:'SUBMIT_ICEBREAKER',slot,text:'мой кот купил себе завод'});
      }
      assert.equal(g.phase,'response');checkLocked();
      for(const conn of peers){
        const id=conn.playerId, bank=g.wordBanks[id];
        assert(!bank.some(w=>w.authorId===id));
        assert.equal(new Set(bank.map(w=>w.authorId)).size,Math.min(n-1,3));
        if(round===1){
          const q=questionTiles(g,id,0)[0];
          const repeat=Array(11).fill(bank[0].id);
          send(conn,{type:'SUBMIT_RESPONSE',slot:0,responseObj:{wordIds:repeat}});
          assert.equal(g.responses[id]?.length||0,0);
          send(conn,{type:'SUBMIT_RESPONSE',slot:0,responseObj:{wordIds:[bank[0].id,bank[0].id,q.id]}});
          assert.equal(g.responses[id][0].text,phrase([bank[0],bank[0],q]));
          send(conn,{type:'SUBMIT_RESPONSE',slot:1,responseObj:{wordIds:[bank[1].id]}});
          continue;
        }
        const part=i=>({wordIds:[bank[i].id],text:'fake'});
        if(conn===peers[0])pausedSend(conn,round===3?{type:'SUBMIT_FINAL_RESPONSE',slot:0,partA:part(0),partB:part(1)}:{type:'SUBMIT_RESPONSE',slot:0,responseObj:part(0)});
        if(round===3)send(conn,{type:'SUBMIT_FINAL_RESPONSE',slot:0,partA:part(0),partB:part(1)});
        else for(let slot=0;slot<2;slot++)send(conn,{type:'SUBMIT_RESPONSE',slot,responseObj:part(slot)});
        assert.equal(g.responses[id].length,2);
        assert.equal(g.responses[id][0].text,bank[0].text);
      }
      assert.equal(g.phase,'voting');
      for(const {id} of g.players){
        const matches=g.matchups.filter(m=>m.contenders.some(c=>c.playerId===id));
        assert.equal(matches.length,round===3?1:2);
        if(round!==3)assert.deepEqual(matches.map(m=>m.prompt).sort(),[...g.interviewPrompts[id]].sort());
      }
      for(const m of g.matchups){
        checkLocked();
        assert([2,3].includes(m.contenders.length));
        assert(!m.tallied);
        const voter=peers.find(c=>mayVote(m,c.playerId));
        pausedSend(voter,{type:'CAST_VOTE',matchupId:m.id,targetPlayerId:m.contenders.find(c=>c.playerId!==voter.playerId).playerId});
        for(const conn of peers){
          const vote=targetPlayerId=>send(conn,{type:'CAST_VOTE',matchupId:m.id,targetPlayerId});
          vote(conn.playerId);
          assert(!m.votes[conn.playerId]);
          vote(m.contenders.find(c=>c.playerId!==conn.playerId).playerId);
        }
        assert(m.tallied);
        assert.equal(Object.keys(m.votes).length,n===m.contenders.length?n:n-m.contenders.length);
        assert.equal(g.timeLeft,8);
        const scores=g.players.map(p=>p.score);
        freezeStage('manual');
        advanceResults();
        assert.equal(g.matchups[g.currentMatchupIdx],m);
        continueStage();
        tallyCurrentMatchup();
        assert.deepEqual(g.players.map(p=>p.score),scores);
        advanceResults();
      }
      checkLocked();
      assert.equal(g.phase,round===3?'final_results':'round_results');
      assert.equal(g.timeLeft,round===3?0:12);
      if(round===3){
        advanceResults();
        assert.equal(g.phase,'final_results');
        assert.equal(g.deadline,0);
      }
    }
    console.log(n+' players passed');
  }
}
const noop=()=>{};
new Function('assert','window','document','setTimeout','setInterval',
  script.replace('  // Initial render',()=> '('+run.toString()+')();\n  // Initial render')
)(assert,{addEventListener:noop},{getElementById:noop},noop,noop);
