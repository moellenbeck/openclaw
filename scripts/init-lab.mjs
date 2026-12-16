import fs from 'node:fs';
import { remotePeer } from './remote-peer.mjs';
fs.mkdirSync('/lab/state', {recursive:true, mode:0o700});
fs.mkdirSync('/lab/workspace', {recursive:true, mode:0o755});
// These synthetic credentials are valid only inside the isolated test network.
const config = {
  gateway: { mode:'local', bind:'lan', port:18789, auth:{mode:'token',token:'a2a-lab-synthetic-gateway-token'}, controlUi:{enabled:false} },
  agents:{defaults:{workspace:'/lab/workspace',model:{primary:'lab/fixture'},skipBootstrap:true}},
  models:{mode:'merge',providers:{lab:{baseUrl:'http://model:8080/v1',apiKey:'fixture-only',api:'openai-completions',models:[{id:'fixture',name:'A2A deterministic fixture',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:32000,maxTokens:1024}]}}},
  tools:{allow:['message','ask_user'],deny:['group:runtime','group:fs','group:web','group:ui','group:automation','group:sessions','group:memory']},
  plugins:{allow:['a2a','openai'],entries:{a2a:{enabled:true},openai:{enabled:true}}},
  channels:{a2a:{enabled:true,advertisedUrl:'http://ingress:8080',rateLimitPerMinute:120,peers:{alpha:{token:'a2a-lab-synthetic-alpha'},beta:{token:'a2a-lab-synthetic-beta'},remote:remotePeer}}},
  discovery:{mdns:{mode:'off'}},
};
fs.writeFileSync('/lab/state/openclaw.json', JSON.stringify(config,null,2),{mode:0o600});
