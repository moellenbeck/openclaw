import fs from 'node:fs';
import { remotePeer } from './remote-peer.mjs';
const path = '/lab/state/openclaw.json';
const config = JSON.parse(fs.readFileSync(path, 'utf8'));
config.channels.a2a.peers.remote = remotePeer;
config.tools.allow = ['message', 'ask_user'];
config.tools.deny = config.tools.deny.filter(group => group !== 'group:messaging');
fs.writeFileSync(path, JSON.stringify(config, null, 2), { mode: 0o600 });
