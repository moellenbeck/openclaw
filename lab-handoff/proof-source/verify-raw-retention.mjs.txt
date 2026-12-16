import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const { expired, fresh } = JSON.parse(await fs.readFile('/lab/raw-retention-proof.json', 'utf8'));
const deadline = Date.now() + 210_000;
while (true) {
  try { await fs.stat(expired); } catch (error) { if (error.code === 'ENOENT') break; throw error; }
  assert.ok(Date.now() < deadline, 'Native media cleanup did not expire the staged fixture');
  await new Promise(resolve => setTimeout(resolve, 1000));
}
await assert.rejects(fs.stat(expired), { code: 'ENOENT' });
assert.ok((await fs.stat(fresh)).isFile());
console.log(JSON.stringify({ nativeGatewayMaintenanceRemovedExpiredInput: true, freshInputRetained: true, nativeTtlHours: 24 }));
