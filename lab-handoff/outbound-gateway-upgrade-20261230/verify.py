#!/usr/bin/env python3
"""Cross-check recorded synthetic evidence and prepare a bounded shareable export."""
import collections
import hashlib
import json
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parent
HEAD = 'c31ca408eb8efb5fbe8ea36251352e2ea721dd55'
BUILD = ROOT / 'build-attempt-1/build'
PUBLIC = ROOT / 'handoff'
PUBLIC.mkdir(exist_ok=False)

def read(path):
    return json.loads(path.read_text())

def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + '\n')

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

build = read(BUILD / 'result.json')
assert build['head'] == HEAD
assert read(BUILD / 'full-build.json')['exitCode'] == 0
assert read(BUILD / 'cleanup.json')['exitCode'] == 0
for phase in ['source-before', 'source-after']:
    checked = read(BUILD / (phase + '.stdout'))
    assert checked['commit'] == HEAD and checked['checked'] == 71038 and checked['mismatches'] == []

summary = {'head': HEAD, 'image': build['image'], 'fullBuildPassed': True, 'sourceFilesVerified': 71038, 'runs': {}}
for scenario, protocol, upgrade in [('v1','v1',False), ('legacy','legacy',False), ('legacy-no-id','legacy-no-id',False), ('upgrade','legacy-no-id',True)]:
    turns = 12 if upgrade else 10
    sends = 4 if upgrade else 3
    folder = ROOT / 'evidence' / (scenario + '-attempt-1')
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
    assert len(gateway_starts) == (3 if upgrade else 2) and gateway_starts[0]['pid'] != gateway_starts[1]['pid']

    hooks = [json.loads(line) for line in (runtime / 'tool-hook-observations.jsonl').read_text().splitlines() if line]
    assert len(hooks) == turns*2 and collections.Counter(h['phase'] for h in hooks) == {'before': turns, 'after': turns}
    native = [s for s in report['stages'] if 'hook' in s]
    assert len(native) == turns and report['modelCalls'] == turns*2
    assert len({s['hook']['runId'] for s in native}) == turns
    for stage in native:
        after_hook = stage['hook']
        assert after_hook in hooks
        pair = [h for h in hooks if h['phase'] == 'before' and h['toolCallId'] == after_hook['toolCallId'] and h['runId'] == after_hook['runId']]
        assert len(pair) == 1 and stage['toolCalls'] == 1
        if after_hook['action'] == 'read':
            assert pair[0]['idempotencyKey'] == after_hook['idempotencyKey']

    wire = [json.loads(line) for line in (runtime / 'peer-requests.jsonl').read_text().splitlines() if line]
    counts = collections.Counter(w['method'] for w in wire)
    expected = {'SendMessage': sends, 'GetTask': 4} if protocol == 'v1' else {'SendMessage': sends, 'message/send': sends, 'GetTask': 4, 'tasks/get': 4}
    assert counts == expected
    assert report['peerCounters'] == {'sends': sends, 'gets': 4, 'rejectedNegotiations': 0 if protocol == 'v1' else sends+4, 'requests': sends+4 if protocol == 'v1' else 2*(sends+4)}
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
    if upgrade:
        assert report['upgradeProof']['from'] == '2026.12.21'
        ub = read(runtime / 'upgrade-sessions-before.stdout')
        ua = read(runtime / 'upgrade-sessions-after.stdout')
        owner = next(x for x in ub['sessions'] if x['sessionId'] == report['upgradeProof']['sessionId'])
        assert any(x['key']==owner['key'] and x['sessionId']==owner['sessionId'] for x in ua['sessions'])
        hb=read(runtime / 'upgrade-history-before.stdout')['messages']
        ha=read(runtime / 'upgrade-history-after.stdout')['messages']
        assert hb == ha and len(hb)>0
        stable_wire=[w for w in wire if w['runtime']=='stable']
        candidate_wire=[w for w in wire if w['runtime']=='candidate' and w['method']=='message/send']
        assert [w['method'] for w in stable_wire]==['SendMessage','message/send']
        assert len(candidate_wire)==3
        def normalized_send(w):
            value=json.loads(json.dumps(w['params']))
            value['message'].pop('messageId')
            return value
        assert all(normalized_send(w)==normalized_send(stable_wire[-1]) for w in candidate_wire)
        stage=stages['pre-upgrade-task-no-receipt-denied']
        bh=next(h for h in hooks if h['phase']=='before' and h['toolCallId']==stage['hook']['toolCallId'])
        assert not [w for w in wire if bh['at']<=w['at']<=stage['at']]
    target = PUBLIC / 'evidence' / scenario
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
    summary['runs'][scenario] = {'success': True, 'nativeTurns': turns, 'modelCalls': turns*2, 'seconds': report['wallTimeMs']/1000,
        'peerMethods': dict(counts), 'oldKeyReused': True, 'newRun': True, 'sameSessionId': True, 'changedLifecycleRevision': True, 'postResetDeniedPeerRequests': 0, 'newTaskReadSucceeded': True, 'restartChecked': True}

summary['ownedBuildAndRuntimeContainersRemoved'] = 5
summary['upgradeFrom'] = 'npm openclaw@2026.12.21'
save(ROOT / 'verification.json', summary)
save(PUBLIC / 'results.json', summary)
save(PUBLIC / 'build.json', {'head': HEAD, 'image': build['image'], 'baseImage': build['baseImage'], 'build': read(BUILD / 'full-build.json'), 'sourceBefore': read(BUILD / 'source-before.stdout'), 'sourceAfter': read(BUILD / 'source-after.stdout'), 'toolchain': (BUILD / 'toolchain.stdout').read_text(), 'sourceManifestSha256': digest(ROOT / 'build-attempt-1/source-manifest.json')})
for filename in ['run.mjs', 'replay-probe.ts']:
    target = PUBLIC / 'harness' / filename
    target.parent.mkdir(exist_ok=True)
    shutil.copyfile(ROOT / 'harness' / filename, target)

save(PUBLIC / 'artifact-sha256.json', {str(p.relative_to(PUBLIC)): digest(p) for p in sorted(PUBLIC.rglob('*')) if p.is_file()})
print(json.dumps(summary, indent=2))
