import fs from 'node:fs';
const path = '/lab/state/openclaw.json';
const config = JSON.parse(fs.readFileSync(path, 'utf8'));
config.tools.allow = ['message', 'ask_user', 'secrets'];
config.tools.deny = [...new Set(config.tools.deny.flatMap(entry => entry === 'group:runtime' ? ['exec', 'process', 'code_execution'] : [entry]))];
config.gateway.controlUi = { enabled: true, allowedOrigins: [process.env.A2A_LAB_BASE] };
config.gateway.publicOrigin = process.env.A2A_LAB_BASE;
fs.writeFileSync(path, JSON.stringify(config, null, 2), { mode: 0o600 });
