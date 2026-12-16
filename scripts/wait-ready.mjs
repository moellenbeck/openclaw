import { setTimeout } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
const deadline = Date.now() + 90_000;
const recoverCrashLoop = process.argv.includes('--recover-lab-crash-loop');
if (recoverCrashLoop && (process.env.OPENCLAW_CONFIG_PATH !== '/lab/state/openclaw.json' || process.env.OPENCLAW_GATEWAY_TOKEN !== 'a2a-lab-synthetic-gateway-token')) throw new Error('Crash-loop recovery is restricted to the isolated lab');
let recovered = false;
let lastObservation = 'No response';
while (Date.now() < deadline) {
  try {
    // The public card can be absent (404) while native crash-loop safe mode is
    // active. Probe the authenticated A2A route independently of discovery.
      const response = await fetch('http://127.0.0.1:18789/a2a/v1', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer a2a-lab-synthetic-alpha' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 'lab-readiness', method: 'GetTask', params: { id: 'lab-readiness-missing-task' } }),
        signal: AbortSignal.timeout(2000),
      });
      const body = await response.text();
      lastObservation = `HTTP ${response.status}: ${body.slice(0, 200)}`;
      if (response.ok && JSON.parse(body).error?.code === -32001) {
        console.log(JSON.stringify({ a2aReady: true, recoveredCrashLoop: recovered }));
        process.exit(0);
      }
      if (response.status === 503 && body === 'Channel autostart is suppressed by crash-loop safe mode' && recoverCrashLoop && !recovered) {
        execFileSync('node', ['openclaw.mjs', '--profile', 'a2a-lab', 'gateway', 'call', 'channels.start', '--params', JSON.stringify({ channel: 'a2a' })], { cwd: '/app', stdio: 'inherit', timeout: 30_000 });
        recovered = true;
        console.log('Recovered A2A through the native operator channel-start action after intentional lab crashes');
      }
  } catch (error) { lastObservation = error.message; }
  await setTimeout(500);
}
throw new Error(`A2A Gateway was not ready within 90 seconds; last observation: ${lastObservation}`);
