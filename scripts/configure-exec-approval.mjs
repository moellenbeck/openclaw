import fs from 'node:fs';
const path = '/lab/state/openclaw.json';
const config = JSON.parse(fs.readFileSync(path, 'utf8'));
config.tools.allow = [...new Set([...config.tools.allow, 'exec'])];
config.tools.deny = config.tools.deny.filter(tool => tool !== 'exec');
config.tools.exec = { host: 'gateway', mode: 'ask' };
fs.writeFileSync(path, JSON.stringify(config, null, 2), { mode: 0o600 });
