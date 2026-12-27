import assert from 'node:assert/strict';
import worker from './turn-worker.mjs';
const env={HOST_PASSWORD:crypto.randomUUID(),TURN_SECRET:crypto.randomUUID(),TURN_URLS:'turn:example.org:3478,turns:example.org:443'};
const call=async body=>worker.fetch(new Request('https://example.org',{method:'POST',
  headers:{Origin:'https://kronarub.github.io'},body:JSON.stringify({room:'TEST',...body})}),env);
assert.equal((await call({password:'invalid'})).status,403);
const host=await (await call({password:env.HOST_PASSWORD})).json();
assert(host.ticket);
const client=await (await call({ticket:host.ticket})).json();
assert.equal(client.iceServers[0].urls.length,2);
assert.notEqual(client.iceServers[0].credential,host.iceServers[0].credential);
assert.equal((await call({ticket:host.ticket,room:'ELSE'})).status,403);
assert(!JSON.stringify(host).includes(env.TURN_SECRET));
console.log('TURN ticket and room access passed');

const origin='https://kronarub.github.io';
const request=(method,body,from=origin)=>new Request('https://example.org',{method,headers:{Origin:from},body});
const valid=JSON.stringify({password:env.HOST_PASSWORD,room:'TEST'});
const preflight=await worker.fetch(request('OPTIONS'),env);
assert.equal(preflight.status,200);
assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
assert.equal(preflight.headers.get('cache-control'),'no-store');
assert.equal((await worker.fetch(request('POST',valid,'https://other.invalid'),env)).status,403);
assert.equal((await worker.fetch(request('GET'),env)).status,403);
assert.equal((await worker.fetch(request('POST','{'),env)).status,400);
assert.equal((await call({room:'bad'})).status,400);
assert.equal((await worker.fetch(request('POST',valid),{HOST_PASSWORD:env.HOST_PASSWORD})).status,503);
const expires=Number(host.ticket.split('.')[0]);
const realNow=Date.now;
try{
  Date.now=()=>expires*1000-1;
  assert.equal((await call({ticket:host.ticket})).status,200);
  Date.now=()=>expires*1000;
  assert.equal((await call({ticket:host.ticket})).status,403);
}finally{Date.now=realNow}
const original=globalThis.fetch;
try{
  const fallback={HOST_PASSWORD:env.HOST_PASSWORD,TURN_KEY_ID:'example',TURN_KEY_API_TOKEN:'test-only'};
  globalThis.fetch=async()=>new Response(null,{status:500});
  assert.equal((await worker.fetch(request('POST',valid),fallback)).status,502);
  let ttl;
  const iceServers=[{urls:['turn:example.org:3478']}];
  globalThis.fetch=async(_,options)=>{
    ttl=JSON.parse(options.body).ttl;
    return Response.json({iceServers});
  };
  const response=await worker.fetch(request('POST',valid),fallback);
  assert.equal(response.status,200);
  assert.equal(ttl,5400);
  assert.deepEqual((await response.json()).iceServers,iceServers);
}finally{globalThis.fetch=original}
console.log('Origin, preflight, expiry and provider responses passed');
