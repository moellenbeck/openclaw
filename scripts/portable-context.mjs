import assert from 'node:assert/strict';
import fs from 'node:fs';
assert.match(process.env.COMPOSE_PROJECT_NAME ?? '', /^a2a-portable-[a-f0-9]{12}$/);
assert.match(process.env.A2A_LAB_BASE ?? '', /^http:\/\/127\.0\.0\.1:[0-9]+$/);
const config = JSON.parse(fs.readFileSync(process.env.COMPOSE_FILE, 'utf8'));
assert.equal(config.name, process.env.COMPOSE_PROJECT_NAME);
assert.equal(config.services.gateway.environment.OPENCLAW_STATE_DIR, '/lab/state');
