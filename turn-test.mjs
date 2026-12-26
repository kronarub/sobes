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
