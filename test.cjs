const assert = require('node:assert/strict');
const {test} = require('node:test');
const html = require('node:fs').readFileSync('index.html','utf8');
const scripts = [...html.matchAll(/<script id="game">([\s\S]*?)<\/script>/g)];
assert.equal(scripts.length,1,'Expected one game script');
const body = /^\s*\(\(\) => \{([\s\S]+)\}\)\(\);\s*$/.exec(scripts[0][1]);
assert(body,'Expected the game closure');

// Each test gets its own state, fake timers, repeatable deck and no DOM rendering.
// Return a small test interface from the closure, without changing browser code.
const create = new Function('window','document','setTimeout','setInterval','Math','Date',
  body[1] + `
    render=showToast=()=>{};
    appState.timerSeconds=0;
    appState.peerStatus='ready';
    appState.mode='host';
    return {appState, resetGameToLobby, handleHostIncoming, startRound, clientConns,
      freezeStage, broadcastState, continueStage, pauseStatus, buildPersonalizedPayload,
      cleanAnswer, countWords, tokenizeRussian, phrase, questionTiles, fits, fresh,
      advanceResults, tallyCurrentMatchup, renderRoundResults, forceFinishIcebreakers};
  `);
const now=1800000000000;
function game(seed=42){
  const noop=()=>{};
  const math=Object.create(Math);
  math.random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  return create({addEventListener:noop},{getElementById:noop},noop,noop,math,
    class extends Date {static now(){return now}});
}

for(let n=3;n<=10;n++){
  test('Full party, exact points and transitions for '+n+' players',()=>{
    const {appState,resetGameToLobby,handleHostIncoming,startRound,clientConns,
      freezeStage,broadcastState,continueStage,pauseStatus,buildPersonalizedPayload,
      cleanAnswer,countWords,tokenizeRussian,phrase,questionTiles,advanceResults,
      tallyCurrentMatchup}=game(n);
    resetGameToLobby();
    const g=appState.game;
    const peers=Array.from({length:n},(_,i)=>({peer:'peer'+i,playerId:null}));
    peers.forEach((conn,i)=>handleHostIncoming(conn,{type:'JOIN',playerId:'pl_100000'+i,name:'Test'+i,key:'k'.repeat(32)}));
    assert.equal(g.players.length,n);
    let screen;
    const viewer=clientConns.tv={peer:'tv',open:true,send(msg){
      if(msg.type==='STATE_SYNC')screen=structuredClone(msg.payload);
    }};
    handleHostIncoming(viewer,{type:'WATCH'});
    assert(screen.viewer);
    assert.equal(screen.players.length,n);
    assert(!screen.players.some(p=>'key' in p||'connId' in p));
    assert(!('myPrompts' in screen||'myBank' in screen||'myInterviews' in screen));
    handleHostIncoming(viewer,{type:'JOIN',playerId:'pl_viewer10',name:'Viewer',key:'a'.repeat(32)});
    assert.equal(g.players.length,n);
    assert(!viewer.playerId);
    for(let round=1;round<=3;round++){
      if(round===1)startRound(1);
      else advanceResults();
      assert.equal(g.round,round);
      assert.equal(g.phase,'icebreaker');
      assert.equal(screen.phase,'icebreaker');
      assert.equal(screen.round,round);
      const before=g.revision;
      handleHostIncoming(viewer,{type:'SUBMIT_ICEBREAKER',playerId:peers[0].playerId,slot:0,round,text:'мой кот купил себе завод'});
      assert.equal(g.revision,before);
      screen=null;
      handleHostIncoming(viewer,{type:'PING',revision:-1});
      assert.equal(screen.revision,before);
      const [voteValue,royalty,bonus]=[[200,40,150],[300,60,200],[450,80,250]][round-1];
      const expected=Object.fromEntries(g.players.map(p=>[p.id,{votePts:0,royaltyPts:0,rainbowPts:0}]));
      const initial=Object.fromEntries(g.players.map(p=>[p.id,p.score]));
      const royalties=Object.fromEntries(g.players.map(p=>[p.id,p.royaltyTotal]));
      function checkPoints(){
        assert.deepEqual(g.lastRoundDeltas,expected);
        for(const p of g.players){
          const d=expected[p.id];
          assert.equal(p.score,initial[p.id]+d.votePts+d.royaltyPts+d.rainbowPts,'round '+round+' score '+p.id);
          assert.equal(p.royaltyTotal,royalties[p.id]+d.royaltyPts);
        }
      }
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
          expected[bank[0].authorId].royaltyPts+=royalty;
          expected[bank[1].authorId].royaltyPts+=royalty;
          const q=questionTiles(g,id,0)[0];
          const repeat=Array(11).fill(bank[0].id);
          send(conn,{type:'SUBMIT_RESPONSE',slot:0,responseObj:{wordIds:repeat}});
          assert.equal(g.responses[id]?.length||0,0);
          send(conn,{type:'SUBMIT_RESPONSE',slot:0,responseObj:{wordIds:[bank[0].id,bank[0].id,q.id]}});
          assert.equal(g.responses[id][0].text,phrase([bank[0],bank[0],q]));
          send(conn,{type:'SUBMIT_RESPONSE',slot:1,responseObj:{wordIds:[bank[1].id]}});
          continue;
        }
        // Use exactly one tile per author. Duplicate the same IDs across
        // both parts: two separate answers in II, a single answer in III.
        const authors=new Map();
        for(const w of bank)if(!authors.has(w.authorId))authors.set(w.authorId,w.id);
        const times=round===3?1:2;
        for(const author of authors.keys())expected[author].royaltyPts+=times*royalty;
        expected[id].rainbowPts+=times*bonus;
        const part=()=>({wordIds:[...authors.values()],text:'fake'});
        if(conn===peers[0])pausedSend(conn,round===3?{type:'SUBMIT_FINAL_RESPONSE',slot:0,partA:part(0),partB:part(1)}:{type:'SUBMIT_RESPONSE',slot:0,responseObj:part(0)});
        if(round===3)send(conn,{type:'SUBMIT_FINAL_RESPONSE',slot:0,partA:part(0),partB:part(1)});
        else for(let slot=0;slot<2;slot++)send(conn,{type:'SUBMIT_RESPONSE',slot,responseObj:part(slot)});
        assert.equal(g.responses[id].length,2);
        assert.equal(g.responses[id][0].text,[...authors.values()].map(wid=>bank.find(w=>w.id===wid).text).join(' '));
      }
      assert.equal(g.phase,'voting');
      checkPoints();
      for(const {id} of g.players){
        const matches=g.matchups.filter(m=>m.contenders.some(c=>c.playerId===id));
        assert.equal(matches.length,round===3?1:2);
        if(round!==3)assert.deepEqual(matches.map(m=>m.prompt).sort(),[...g.interviewPrompts[id]].sort());
      }
      for(const m of g.matchups){
        checkLocked();
        assert([2,3].includes(m.contenders.length));
        assert(!m.tallied);
        const ballot=screen.currentMatchup;
        assert.equal(ballot.id,m.id);
        assert.equal(ballot.voteCount,0);
        assert(!('votes' in ballot));
        assert(ballot.contenders.every(c=>!('playerId' in c||'name' in c||'cuts' in c||'count' in c)));
        send(viewer,{type:'CAST_VOTE',matchupId:m.id,targetPlayerId:m.contenders[0].playerId});
        assert.deepEqual(m.votes,{});
        const eligible=id=>m.contenders.length===n||!m.contenders.some(c=>c.playerId===id);
        const voter=peers.find(c=>eligible(c.playerId));
        pausedSend(voter,{type:'CAST_VOTE',matchupId:m.id,targetPlayerId:m.contenders.find(c=>c.playerId!==voter.playerId).playerId});
        for(const conn of peers){
          const vote=targetPlayerId=>send(conn,{type:'CAST_VOTE',matchupId:m.id,targetPlayerId});
          vote(conn.playerId);
          assert(!m.votes[conn.playerId]);
          const target=m.contenders.find(c=>c.playerId!==conn.playerId).playerId;
          send(conn,{type:'CAST_VOTE',matchupId:'old',targetPlayerId:target});
          assert(!m.votes[conn.playerId]);
          vote(target);
          vote(target);
          if(eligible(conn.playerId))expected[target].votePts+=voteValue;
        }
        assert(m.tallied);
        assert(screen.currentMatchup.tallied);
        assert.deepEqual(screen.currentMatchup.contenders.map(c=>c.count),
          m.contenders.map(c=>Object.values(m.votes).filter(v=>v===c.playerId).length));
        checkPoints();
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
      assert.equal(screen.phase,g.phase);
      assert.deepEqual(screen.lastRoundDeltas,g.lastRoundDeltas);
      assert.equal(g.timeLeft,round===3?0:12);
      if(round===3){
        advanceResults();
        assert.equal(g.phase,'final_results');
        assert.equal(g.deadline,0);
      }
    }
    assert.equal(g.phase,'final_results');
  });
}

test('Time limit on session recovery and malformed records',()=>{
  const {fresh}=game();
  for(const ms of [-1,0,1])assert.equal(fresh({room:'TEST',savedAt:now-21600000-ms}),ms<=0);
  for(const data of [{},{savedAt:now,room:'abc'},{savedAt:'0',room:'TEST'}])assert(!fresh(data));
});

test('Valid word and punctuation boundaries',()=>{
  const {fits}=game();
  const tiles=(n,text)=>Array.from({length:n},()=>({text}));
  for(const words of [9,10,11])assert.equal(fits(tiles(words,'кот')),words<=10);
  for(const n of [19,20,21])assert.equal(fits([...tiles(10,'кот'),...tiles(n-10,',')]),n<=20);
});

test('Tied leaders share first place, the next is third',()=>{
  const {appState,renderRoundResults,resetGameToLobby}=game();
  resetGameToLobby();
  appState.game.players=[10,20,20].map((score,id)=>({id,score,name:'P'+id,royaltyTotal:0}));
  const html=renderRoundResults(true,true);
  assert.deepEqual([...html.matchAll(/class="vt-rank">(\d+)/g)].map(m=>Number(m[1])),[1,1,3]);
  assert.match(html,/<p>P1 · P2<\/p>/);
});

for(const round of [1,3]){
  test('Host input limits, replay protection and expiry in round '+round,()=>{
    const {appState,handleHostIncoming,resetGameToLobby,startRound,forceFinishIcebreakers}=game();
    resetGameToLobby();
    const g=appState.game;
    const peers=[0,1,2].map(i=>{
      const c={peer:'peer'+i};
      handleHostIncoming(c,{type:'JOIN',playerId:'pl_100000'+i,name:'Test'+i,key:'k'.repeat(32)});
      return c;
    });
    startRound(round);
    const c=peers[0],id=c.playerId;
    const submit=(text,extra={})=>handleHostIncoming(c,{round,slot:0,type:'SUBMIT_ICEBREAKER',text,...extra});
    const answer=n=>'раз два три четыре '.padEnd(n,'я');
    submit(answer(301));
    submit(answer(300),{gameId:'stale'});
    g.grace=true;
    g.deadline=now;
    submit(answer(300));
    assert.deepEqual(g.icebreakerAnswers[id],[]);
    g.deadline=now+1;
    submit(answer(300));
    submit(answer(299));
    assert.deepEqual(g.icebreakerAnswers[id],[answer(300)]);
    g.grace=false;
    handleHostIncoming(peers[1],{round,slot:0,type:'SUBMIT_ICEBREAKER',text:answer(299)});
    assert.equal(g.icebreakerAnswers[peers[1].playerId][0],answer(299));
    forceFinishIcebreakers();
    const bank=g.wordBanks[id];
    bank.push({id:'comma',text:',',authorId:bank[0].authorId});
    const valid={wordIds:[...Array(10).fill(bank[0].id),...Array(10).fill('comma')]};
    const send=(a,b)=>handleHostIncoming(c,round===3?
      {round,slot:0,type:'SUBMIT_FINAL_RESPONSE',partA:a,partB:b}:
      {round,slot:0,type:'SUBMIT_RESPONSE',responseObj:a});
    for(const wordIds of [[],['unknown'],Array(11).fill(bank[0].id),[...valid.wordIds,'comma']]){
      send({wordIds},valid);
      if(round===3)send(valid,{wordIds});
      assert.equal(g.responses[id].length,0);
    }
    send(valid,valid);
    send(valid,valid);
    assert.equal(g.responses[id].length,round===3?2:1);
    for(const part of g.responses[id])assert.deepEqual(part.wordIds,valid.wordIds);
  });
}
