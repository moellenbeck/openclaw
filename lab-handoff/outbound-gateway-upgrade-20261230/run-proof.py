#!/usr/bin/env python3
"""Run the packaged synthetic proof in a fresh, networkless Docker container."""
import argparse
import json
import pathlib
import subprocess
import sys
import signal
import uuid

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--image', required=True)
p.add_argument('--protocol', choices=['v1', 'legacy', 'legacy-no-id'], default='v1')
p.add_argument('--variant', default='candidate')
p.add_argument('--output', type=pathlib.Path, required=True)
p.add_argument('--upgrade', action='store_true')
args = p.parse_args()
ROOT = pathlib.Path(__file__).resolve().parent
args.output.mkdir(parents=True, exist_ok=False)

def docker(*command, **kwargs):
    return subprocess.run(['docker', *command], check=True, text=True, capture_output=True, **kwargs).stdout

image = json.loads(docker('image', 'inspect', args.image))[0]
allowed_env = {'NODE_OPTIONS', 'PATH', 'NODE_VERSION', 'YARN_VERSION'}
assert not image['Config'].get('Volumes'), 'Image must not declare volumes'
assert all(x.split('=', 1)[0] in allowed_env for x in image['Config'].get('Env', [])), 'Unexpected image environment'
name = 'a2a-replay-proof-' + uuid.uuid4().hex[:12]
def interrupted(signum, frame):
    raise KeyboardInterrupt("Signal " + str(signum))

signal.signal(signal.SIGTERM, interrupted)
cid = None
exit_code = 1
try:
    cid = docker('create', '--name', name, '--label', 'io.openclaw.a2a.replay-proof=20261230',
                 '--network', 'none', '--init', '--user', 'node', '--workdir', '/work',
                 '--memory', '4g', '--cpus', '2', '--pids-limit', '512', '--cap-drop', 'ALL',
                 '--security-opt', 'no-new-privileges', '--entrypoint', 'node',
                 '--env', 'PROOF_PEER_PROTOCOL=' + args.protocol,
                 '--env', 'PROOF_VARIANT=' + args.variant,
                 '--env', 'PROOF_UPGRADE=' + ('1' if args.upgrade else '0'),
                 image['Id'], '/tmp/replay-proof.mjs').strip()
    info = json.loads(docker('inspect', cid))[0]
    assert info['HostConfig']['NetworkMode'] == 'none'
    assert not info['Mounts']
    assert not info['HostConfig']['PortBindings']
    assert all(x.split('=',1)[0] in allowed_env | {'PROOF_PEER_PROTOCOL','PROOF_VARIANT','PROOF_UPGRADE'} for x in info['Config'].get('Env',[]))
    provenance = {k: info[k] for k in ['Id', 'Name', 'Image', 'Created', 'Platform', 'Path', 'Args', 'Mounts', 'HostConfig']}
    provenance['imageConfig'] = image['Config']
    provenance['imageArchitecture'] = image['Architecture']
    (args.output / 'container.json').write_text(json.dumps(provenance, indent=2) + '\n')
    docker('cp', str(ROOT / 'harness/run.mjs'), cid + ':/tmp/replay-proof.mjs')
    docker('cp', str(ROOT / 'harness/replay-probe.ts'), cid + ':/tmp/replay-probe.ts')
    docker('start', cid)
    try:
        exit_code = int(docker('wait', cid, timeout=1200).strip())
    except subprocess.TimeoutExpired:
        (args.output / 'timeout.txt').write_text('Overall proof deadline of 1200 seconds exceeded.\n')
        docker('stop', '--time', '15', cid)
    finally:
        logs = subprocess.run(['docker', 'logs', cid], text=True, capture_output=True)
        (args.output / 'stdout.log').write_text(logs.stdout)
        (args.output / 'stderr.log').write_text(logs.stderr)
        copied = subprocess.run(['docker', 'cp', cid + ':/home/node/a2a-reset-proof', str(args.output / 'runtime')], text=True, capture_output=True)
        (args.output / 'evidence-copy.json').write_text(json.dumps({'exitCode': copied.returncode, 'stderr': copied.stderr}, indent=2) + '\n')
        (args.output / 'exit-code.txt').write_text(str(exit_code) + '\n')
        if copied.returncode != 0:
            exit_code = 1
finally:
    if cid:
        removed = subprocess.run(['docker', 'rm', '--force', cid], text=True, capture_output=True)
        (args.output / 'cleanup.json').write_text(json.dumps({'container': cid, 'exitCode': removed.returncode, 'stdout': removed.stdout, 'stderr': removed.stderr}, indent=2) + '\n')
        if removed.returncode != 0:
            exit_code = 1
print(json.dumps({'output': str(args.output), 'exitCode': exit_code}))
sys.exit(exit_code)
