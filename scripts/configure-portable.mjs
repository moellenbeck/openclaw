import fs from 'node:fs';
import assert from 'node:assert/strict';
import { outputFile } from './raw-file-fixtures.mjs';

const root = '/lab';
const file = `${root}/state/openclaw.json`;
if (process.argv.includes('--init')) {
  assert.ok(!fs.existsSync(file), 'Refusing to overwrite an existing lab configuration');
  await import('./init-lab.mjs');
  await import('./configure-all-features.mjs');
}
const config = JSON.parse(fs.readFileSync(file, 'utf8'));
assert.equal(config.gateway.auth.token, 'a2a-lab-synthetic-gateway-token');
const origin = process.env.A2A_LAB_BASE;
assert.match(origin ?? '', /^http:\/\/127\.0\.0\.1:[0-9]+$/);
config.gateway.publicOrigin = origin;
config.gateway.controlUi.allowedOrigins = [origin];
config.channels.a2a.advertisedUrl = 'http://ingress:8080';
config.channels.a2a.rateLimitPerMinute = 0;
config.channels.a2a.allowRawFiles = process.argv.includes('--enabled');
config.attachments = { ...config.attachments, ttlHours: 24 };
fs.writeFileSync('/lab/workspace/a2a-output.bin', outputFile, { mode: 0o600 });
fs.writeFileSync('/lab/workspace/a2a-large.bin', Buffer.alloc(128 * 1024 + 1), { mode: 0o600 });
fs.writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });
console.log(JSON.stringify({ initialized: process.argv.includes('--init'), rawEnabled: config.channels.a2a.allowRawFiles, ttlHours: 24 }));
