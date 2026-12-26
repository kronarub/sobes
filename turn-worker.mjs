// Optional credential broker. Install separately from the Pages site.
const enc = new TextEncoder();
const base64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
async function mac(secret, text, hash='SHA-256'){
  const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash},false,['sign']);
  return base64(await crypto.subtle.sign('HMAC',key,enc.encode(text)));
}
export default {
  async fetch(req,env){
    const origin=env.GAME_ORIGIN || 'https://kronarub.github.io';
    if(req.headers.get('Origin')!==origin)return new Response(null,{status:403});
    const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS',
      'Access-Control-Allow-Headers':'Content-Type','Cache-Control':'no-store'};
    const reply=(status,data={})=>Response.json(data,{headers,status});
    if(req.method==='OPTIONS')return new Response(null,{headers});
    if(req.method!=='POST'||!env.HOST_PASSWORD||env.HOST_PASSWORD.length<20)return reply(403);
    try{
      const {room,password,ticket}=await req.json();
      if(!/^[A-Z0-9]{4}$/.test(room))return reply(400);
      const now=Math.floor(Date.now()/1000);
      const host=typeof password==='string' && password===env.HOST_PASSWORD;
      const expires=host?now+3600:Number(String(ticket).split('.')[0]);
      if(!Number.isSafeInteger(expires)||expires<=now||expires>now+3600)return reply(403);
      const signed=expires+'.'+await mac(env.HOST_PASSWORD,'sobes:'+room+':'+expires);
      if(!host&&ticket!==signed)return reply(403);
      const ttl=5400;
      let iceServers;
      if(env.TURN_SECRET && env.TURN_URLS){
        const username=(now+ttl)+':'+room+'-'+crypto.randomUUID();
        iceServers=[{urls:env.TURN_URLS.split(',').map(s=>s.trim()),username,
          credential:await mac(env.TURN_SECRET,username,'SHA-1')}];
      }else if(env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN){
        const response=await fetch('https://rtc.live.cloudflare.com/v1/turn/keys/'+encodeURIComponent(env.TURN_KEY_ID)+'/credentials/generate-ice-servers',{
          method:'POST',headers:{Authorization:'Bearer '+env.TURN_KEY_API_TOKEN,'Content-Type':'application/json'},
          body:JSON.stringify({ttl})
        });
        if(!response.ok)return reply(502);
        iceServers=(await response.json()).iceServers;
      }else return reply(503);
      return reply(200,{iceServers,ticket:signed});
    }catch{return reply(400)}
  }
};
