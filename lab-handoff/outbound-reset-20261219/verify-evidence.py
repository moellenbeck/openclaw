#!/usr/bin/env python3
"""Check the recorded comparison, wire evidence, isolation, and cleanup."""
import json
import hashlib
import pathlib

root = pathlib.Path(__file__).resolve().parent / 'evidence'
matrix = []
for name in ['candidate-v1', 'candidate-legacy', 'parent-v1', 'diagnostic-v1', 'diagnostic-legacy']:
    folder = root / name
    report = json.loads((folder / 'runtime/report.json').read_text())
    stages = {s['name']: s for s in report['stages']}
    wire = [json.loads(line) for line in (folder / 'runtime/peer-requests.jsonl').read_text().splitlines() if line]
    container = json.loads((folder / 'isolation.json').read_text())
    assert container['networkMode'] == 'none', name
    assert not container['mounts'] and not container['portBindings'], name
    assert json.loads((folder / 'cleanup.json').read_text())['exitCode'] == 0, name
    assert json.loads((folder / 'evidence-copy.json').read_text())['exitCode'] == 0, name
    assert report['gatewayExit'] == {'code': 0, 'signal': None}, name
    assert not any(report.get(k) for k in ['modelError', 'peerError', 'cleanupError']), name
    counts = report['peerCounters']
    assert len(wire) == counts['requests'], name
    assert sum(x['method'] in ['GetTask', 'tasks/get'] for x in wire if report['protocol'] == 'v1' or x['method'] == 'tasks/get') == counts['gets'], name
    assert stages['originating-send']['readAvailable'] is True, name
    if name.startswith('candidate-'):
        assert report['success'] is False and 'beforeReset' not in report, name
        assert stages['originating-read']['allowed'] is False and stages['originating-read']['denied'] is True, name
        assert counts['sends'] == 1 and counts['gets'] == 0, name
        assert (folder / 'exit-code.txt').read_text().strip() == '1', name
        outcome = 'failed positive read before reset'
    else:
        assert stages['originating-read']['allowed'] is True, name
        before, after = report['beforeReset'], report['afterReset']
        assert before['sessionId'] == after['sessionId'], name
        assert after['lifecycleRevision'] and after['lifecycleRevision'] != before['lifecycleRevision'], name
        reset_at = stages['real-reset-preserved-id-changed-revision']['at']
        read_at = stages['post-reset-old-task-denied']['at']
        during_read = [x for x in wire if reset_at <= x['at'] <= read_at]
        if name == 'parent-v1':
            assert report['success'] is False and 'old task result remained readable' in report['error'], name
            assert stages['post-reset-old-task-denied']['allowed'] is True, name
            assert counts['gets'] == 2 and counts['sends'] == 2, name
            assert len(during_read) == 1 and during_read[0]['method'] == 'GetTask', name
            assert (folder / 'exit-code.txt').read_text().strip() == '1', name
            outcome = 'reproduced old task read after real reset'
        else:
            assert report['success'] is True and not report.get('error'), name
            assert counts['gets'] == 4 and counts['sends'] == 3, name
            assert not during_read, name
            for case in ['foreign-session-denied', 'foreign-peer-denied', 'post-reset-old-task-denied', 'post-restart-old-task-denied']:
                assert stages[case]['denied'] is True and stages[case]['allowed'] is False, (name, case)
                assert stages[case + '-zero-peer-io']['delta'] == 0, (name, case)
            for case in ['independent-source-read-after-reset', 'post-reset-new-read']:
                assert stages[case]['allowed'] is True, (name, case)
            assert stages['post-reset-new-send']['readAvailable'] is True, name
            assert 'post-reset-turn-retained-reset-identity' in stages and 'explicit-operator-reconciliation-allowed' in stages, name
            assert (folder / 'exit-code.txt').read_text().strip() == '0', name
            outcome = 'passed full lifecycle sequence'
    matrix.append({'run': name, 'outcome': outcome, 'seconds': report['wallTimeMs'] / 1000, 'peerCounters': counts})

lineage = json.loads((root / 'source-lineage.json').read_text())
assert lineage['diagnosticChangedFiles'] == ['src/gateway/server-methods/send.ts']
assert len(lineage['parentChangedFiles']) == 14
for variant in ['candidate', 'parent', 'diagnostic']:
    verified = json.loads((root / ('source-verification-' + variant + '.json')).read_text())
    assert verified['checked'] == 69848 and not verified['mismatches'], variant

result = {'comparisonVerified': True, 'runs': matrix}
assert result == json.loads((root / 'comparison.json').read_text())
manifest = json.loads((root.parent / 'export-manifest.json').read_text())
for filename, expected in manifest['files'].items():
    assert hashlib.sha256((root.parent / filename).read_bytes()).hexdigest() == expected['sha256'], filename
print(json.dumps(result, indent=2))
