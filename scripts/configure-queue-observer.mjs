import fs from 'node:fs';
const path = '/lab/state/openclaw.json';
const config = JSON.parse(fs.readFileSync(path, 'utf8'));
config.diagnostics = { ...config.diagnostics, enabled: true };
config.messages = { ...config.messages, queue: { ...config.messages?.queue, byChannel: { ...config.messages?.queue?.byChannel, a2a: 'followup' } } };
config.plugins.allow = [...new Set([...config.plugins.allow, 'a2a-lab-queue-observer'])];
config.plugins.entries['a2a-lab-queue-observer'] = { enabled: true };
config.plugins.load = { ...config.plugins.load, paths: [...new Set([...(config.plugins.load?.paths ?? []), '/lab-scripts/queue-observer'])] };
fs.writeFileSync(path, JSON.stringify(config, null, 2), { mode: 0o600 });
