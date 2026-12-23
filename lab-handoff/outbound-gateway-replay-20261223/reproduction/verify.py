#!/usr/bin/env python3
"""Cross-check recorded synthetic evidence and prepare a bounded shareable export."""
import collections
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys

PACKAGE = Path(__file__).resolve().parent.parent
ROOT = Path(sys.argv[1]).resolve()
HEAD = 'ab40f9f87bb426aadad9a548b8b57ed2aa4af781'
PUBLIC = ROOT / 'shareable'
PUBLIC.mkdir(exist_ok=False)

def read(path):
    return json.loads(path.read_text())

def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + '\n')

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

build = read(ROOT / 'build/result.json')
assert build['head'] == HEAD
assert read(ROOT / 'build/full-build.json')['exitCode'] == 0
assert read(ROOT / 'build/cleanup.json')['exitCode'] == 0
for phase in ['source-before', 'source-after']:
    checked = read(ROOT / ('build/' + phase + '.stdout'))
    assert checked['commit'] == HEAD and checked['checked'] == 69848 and checked['mismatches'] == []

summary = {'head': HEAD, 'image': build['image'], 'fullBuildPassed': True, 'sourceFilesVerified': 69848, 'runs': {}}
for protocol in ['v1', 'legacy']:
    folder = ROOT / 'evidence' / (protocol + '-attempt-1')
    runtime = folder / 'runtime'
    report = read(runtime / 'report.json')
    assert report['success'] is True and not any(report.get(k) for k in ['error', 'cleanupError', 'modelError', 'peerError'])
    assert (folder / 'exit-code.txt').read_text().strip() == '0'
    assert read(folder / 'cleanup.json')['exitCode'] == 0
    assert read(folder / 'evidence-copy.json')['exitCode'] == 0
    container = read(folder / 'container.json')
    assert container['Image'] == build['image']
    assert not container['Mounts'] and not container['HostConfig']['PortBindings']
    assert container['HostConfig']['NetworkMode'] == 'none'
    assert container['imageConfig']['User'] == 'node'
    assert container['HostConfig']['Privileged'] is False
    stages = {s['name']: s for s in report['stages']}
    origin = stages['originating-read']
    denial = stages['post-reset-old-task-same-key-denied']
    renewed = stages['post-reset-new-read']
    assert origin['allowed'] and renewed['allowed'] and not origin['error'] and not renewed['error']
    assert denial['denied'] and denial['error'] and not denial['allowed']
    before, after = report['beforeReset'], report['afterReset']
    assert before['sessionId'] == after['sessionId'] and before['lifecycleRevision'] != after['lifecycleRevision']
    assert origin['hook']['idempotencyKey'] == denial['hook']['idempotencyKey']
    assert origin['hook']['sessionId'] == denial['hook']['sessionId'] == renewed['hook']['sessionId'] == before['sessionId']
    assert origin['hook']['sessionKey'] == denial['hook']['sessionKey'] == before['key']
    assert origin['hook']['runId'] != denial['hook']['runId']
    assert origin['hook']['toolCallId'] != denial['hook']['toolCallId']
    assert renewed['taskId'] != origin['taskId']
    assert stages['independent-source-read-after-reset']['allowed']
    assert stages['post-restart-old-task-denied']['denied']
    assert report['gatewayExit'] == {'code': 0, 'signal': None}
    gateway_starts = [s for s in report['stages'] if s['name'] == 'gateway-ready']
    assert len(gateway_starts) == 2 and gateway_starts[0]['pid'] != gateway_starts[1]['pid']

    hooks = [json.loads(line) for line in (runtime / 'tool-hook-observations.jsonl').read_text().splitlines() if line]
    assert len(hooks) == 20 and collections.Counter(h['phase'] for h in hooks) == {'before': 10, 'after': 10}
    native = [s for s in report['stages'] if 'hook' in s]
    assert len(native) == 10 and report['modelCalls'] == 20
    assert len({s['hook']['runId'] for s in native}) == 10
    for stage in native:
        after_hook = stage['hook']
        assert after_hook in hooks
        pair = [h for h in hooks if h['phase'] == 'before' and h['toolCallId'] == after_hook['toolCallId'] and h['runId'] == after_hook['runId']]
        assert len(pair) == 1 and stage['toolCalls'] == 1
        if after_hook['action'] == 'read':
            assert pair[0]['idempotencyKey'] == after_hook['idempotencyKey']

    wire = [json.loads(line) for line in (runtime / 'peer-requests.jsonl').read_text().splitlines() if line]
    counts = collections.Counter(w['method'] for w in wire)
    expected = {'SendMessage': 3, 'GetTask': 4} if protocol == 'v1' else {'SendMessage': 3, 'message/send': 3, 'GetTask': 4, 'tasks/get': 4}
    assert counts == expected
    assert report['peerCounters'] == {'sends': 3, 'gets': 4, 'rejectedNegotiations': 0 if protocol == 'v1' else 7, 'requests': 7 if protocol == 'v1' else 14}
    for name in ['foreign-session-denied', 'foreign-peer-denied', 'post-reset-old-task-same-key-denied', 'post-restart-old-task-denied']:
        stage = stages[name]
        before_hook = next(h for h in hooks if h['phase'] == 'before' and h['toolCallId'] == stage['hook']['toolCallId'])
        assert not [w for w in wire if before_hook['at'] <= w['at'] <= stage['at']]
        assert stages[name + '-zero-peer-io']['delta'] == 0
    reset_end = stages['real-reset-preserved-id-changed-revision']['at']
    assert not [w for w in wire if reset_end <= w['at'] <= denial['at']]

    rpc_files = ['sessions-before-reset.stdout', 'actual-sessions-reset.stdout', 'sessions-after-reset-turn.stdout']
    rpc_before = next(s for s in read(runtime / rpc_files[0])['sessions'] if s['key'] == before['key'])
    rpc_reset = read(runtime / rpc_files[1])['entry']
    rpc_after = next(s for s in read(runtime / rpc_files[2])['sessions'] if s['key'] == before['key'])
    assert rpc_before['sessionId'] == rpc_reset['sessionId'] == rpc_after['sessionId'] == before['sessionId']
    assert rpc_before.get('lifecycleRevision') == before['lifecycleRevision']
    assert rpc_reset['lifecycleRevision'] == rpc_after['lifecycleRevision'] == after['lifecycleRevision']
    target = PUBLIC / 'evidence' / protocol
    target.mkdir(parents=True)
    for filename in ['report.json', 'tool-hook-observations.jsonl', 'peer-requests.jsonl', 'tool-observations.json']:
        shutil.copyfile(runtime / filename, target / filename)
    save(target / 'session-rpc-summary.json', {
        'sessionKey': before['key'],
        'before': {k: rpc_before.get(k) for k in ['sessionId', 'lifecycleRevision']},
        'reset': {k: rpc_reset.get(k) for k in ['sessionId', 'lifecycleRevision']},
        'afterNewTurn': {k: rpc_after.get(k) for k in ['sessionId', 'lifecycleRevision']},
        'originalOutputSha256': {f: digest(runtime / f) for f in rpc_files},
    })
    save(target / 'isolation.json', {'image': container['Image'], 'network': 'none', 'mounts': [], 'ports': [], 'user': 'node', 'privileged': False, 'cleanupExitCode': 0})
    summary['runs'][protocol] = {'success': True, 'nativeTurns': 10, 'modelCalls': 20, 'seconds': report['wallTimeMs']/1000,
        'peerMethods': dict(counts), 'oldKeyReused': True, 'newRun': True, 'sameSessionId': True, 'changedLifecycleRevision': True, 'postResetDeniedPeerRequests': 0, 'newTaskReadSucceeded': True, 'restartChecked': True}

before_lab = read(ROOT / 'protected-lab-before.json')
after_lab = []
for old in before_lab:
    result = subprocess.run(['docker', 'inspect', old['id']], capture_output=True, text=True, check=True)
    entry = json.loads(result.stdout)[0]
    after_lab.append({'id': entry['Id'], 'name': entry['Name'], 'image': entry['Image'], 'status': entry['State']['Status'], 'startedAt': entry['State']['StartedAt'], 'finishedAt': entry['State']['FinishedAt']})
save(ROOT / 'protected-lab-after.json', after_lab)
assert before_lab == after_lab
summary['protectedLabContainersUnchanged'] = len(before_lab)
save(ROOT / 'verification.json', summary)
save(PUBLIC / 'results.json', summary)
save(PUBLIC / 'build.json', {'head': HEAD, 'image': build['image'], 'baseImage': build['baseImage'], 'build': read(ROOT / 'build/full-build.json'), 'sourceBefore': read(ROOT / 'build/source-before.stdout'), 'sourceAfter': read(ROOT / 'build/source-after.stdout'), 'toolchain': (ROOT / 'build/toolchain.stdout').read_text(), 'sourceManifestSha256': digest(ROOT / 'source-manifest.json')})
for filename in ['run.mjs', 'replay-probe.ts']:
    target = PUBLIC / 'harness' / filename
    target.parent.mkdir(exist_ok=True)
    shutil.copyfile(PACKAGE / 'harness' / filename, target)
shutil.copyfile(PACKAGE / 'PROOF-SCOPE.md', PUBLIC / 'PROOF-SCOPE.md')
for filename in ['inputs.json', 'recipe-sha256.json']:
    shutil.copyfile(ROOT / filename, PUBLIC / filename)
for filename in ['cold-install.json', 'isolation.json', 'pinned-build-assets.stdout']:
    shutil.copyfile(ROOT / 'build' / filename, PUBLIC / filename)
assert read(ROOT / 'build/cold-install.json')['exitCode'] == 0
assert read(ROOT / 'build/isolation.json')['freshDependencies'] is True
save(PUBLIC / 'artifact-sha256.json', {str(p.relative_to(PUBLIC)): digest(p) for p in sorted(PUBLIC.rglob('*')) if p.is_file()})
print(json.dumps(summary, indent=2))
