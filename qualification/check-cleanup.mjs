// Qualification-only fault injection. Never targets an existing lab.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
const [harnessArgument, evidenceArgument] = process.argv.slice(2);
assert.ok(harnessArgument && evidenceArgument);
const harness = path.resolve(harnessArgument);
const evidence = path.resolve(evidenceArgument);
fs.mkdirSync(evidence, { recursive: true });
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 60_000 });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const summary = [];
for (const mode of ['signal', 'gateway-failure']) {
  const output = path.join(evidence, `cleanup-${mode}`);
  assert.ok(!fs.existsSync(output));
  const log = fs.openSync(path.join(evidence, `cleanup-${mode}-runner.log`), 'wx');
  const child = spawn(process.execPath, [path.join(harness, 'run.mjs'), '--reuse-build', '--output', output], { stdio: ['ignore', log, log] });
  let exited = false;
  const result = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => { exited = true; resolve({ code, signal }); });
  });
  let injected = false;
  const deadline = Date.now() + 300_000;
  try {
    while (!exited && !injected) {
      assert.ok(Date.now() < deadline, 'Never reached the intended runtime boundary');
      let report;
      try { report = JSON.parse(fs.readFileSync(path.join(output, 'report.json'))); } catch { await delay(50); continue; }
      if (report.stages.some(stage => stage.name === 'ready-disabled' && stage.status === 'running')) {
        assert.match(report.project, /^a2a-portable-[a-f0-9]{12}$/);
        const ids = docker('ps', '-q', '--filter', `label=com.docker.compose.project=${report.project}`).trim().split(/\s+/).filter(Boolean);
        assert.ok(ids.length >= 4, 'Must exercise cleanup with running services');
        const containers = JSON.parse(docker('inspect', ...ids));
        for (const container of containers) assert.equal(container.Config.Labels['io.openclaw.a2a.portable.run'], report.project);
        const gateway = containers.find(container => container.Config.Labels['com.docker.compose.service'] === 'gateway');
        assert.ok(gateway);
        const volumes = docker('volume', 'ls', '-q', '--filter', `label=com.docker.compose.project=${report.project}`).trim().split(/\s+/).filter(Boolean);
        assert.equal(volumes.length, 1);
        for (const volume of JSON.parse(docker('volume', 'inspect', ...volumes))) assert.equal(volume.Labels['io.openclaw.a2a.portable.run'], report.project);
        const injection = { mode, project: report.project, stage: 'ready-disabled', containerIds: ids, volumes, injectedAt: new Date().toISOString() };
        if (mode === 'signal') child.kill('SIGTERM');
        else docker('kill', gateway.Id);
        injected = true;
        fs.writeFileSync(path.join(evidence, `cleanup-${mode}-injection.json`), JSON.stringify(injection, null, 2) + '\n');
      }
      await delay(50);
    }
    assert.ok(injected, 'Runner exited before fault injection');
    const exit = await result;
    fs.closeSync(log);
    const report = JSON.parse(fs.readFileSync(path.join(output, 'report.json')));
    assert.equal(exit.code, mode === 'signal' ? 130 : 1);
    assert.equal(report.status, mode === 'signal' ? 'interrupted' : 'failed');
    assert.equal(report.cleanup.passed, true);
    for (const kind of ['container', 'volume', 'network']) {
      const args = kind === 'container' ? ['ps', '-aq'] : [kind, 'ls', '-q'];
      assert.equal(docker(...args, '--filter', `label=com.docker.compose.project=${report.project}`).trim(), '');
    }
    summary.push({ mode, ...exit, status: report.status, cleanupVerified: true, report: path.relative(evidence, path.join(output, 'report.json')) });
    console.log(JSON.stringify(summary.at(-1)));
  } catch (error) {
    if (!exited) { child.kill('SIGTERM'); await result; }
    throw error;
  }
}
fs.writeFileSync(path.join(evidence, 'cleanup-controls.json'), JSON.stringify(summary, null, 2) + '\n');
