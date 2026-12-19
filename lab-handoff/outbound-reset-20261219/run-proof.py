#!/usr/bin/env python3
"""Run the packaged synthetic proof in a fresh, networkless Docker container."""
import argparse
import json
import pathlib
import subprocess
import sys
import uuid

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--image', required=True)
p.add_argument('--protocol', choices=['v1', 'legacy'], default='v1')
p.add_argument('--variant', default='candidate')
p.add_argument('--output', type=pathlib.Path, required=True)
args = p.parse_args()
args.output.mkdir(parents=True, exist_ok=False)

def docker(*command, **kwargs):
    return subprocess.run(['docker', *command], check=True, text=True, capture_output=True, **kwargs).stdout

image = json.loads(docker('image', 'inspect', args.image))[0]
allowed_env = {'NODE_OPTIONS', 'PATH', 'NODE_VERSION', 'YARN_VERSION'}
assert not image['Config'].get('Volumes'), 'Image must not declare volumes'
assert all(x.split('=', 1)[0] in allowed_env for x in image['Config'].get('Env', [])), 'Unexpected image environment'
name = 'a2a-reset-proof-' + uuid.uuid4().hex[:12]
cid = None
exit_code = 1
try:
    cid = docker('create', '--name', name, '--label', 'io.openclaw.a2a.reset-proof=20261219',
                 '--network', 'none', '--init', '--user', 'node', '--workdir', '/work',
                 '--memory', '4g', '--cpus', '2', '--pids-limit', '512', '--cap-drop', 'ALL',
                 '--security-opt', 'no-new-privileges', '--entrypoint', 'node',
                 '--env', 'PROOF_PEER_PROTOCOL=' + args.protocol,
                 '--env', 'PROOF_VARIANT=' + args.variant,
                 image['Id'], '/tmp/reset-proof.mjs').strip()
    info = json.loads(docker('inspect', cid))[0]
    assert info['HostConfig']['NetworkMode'] == 'none'
    assert not info['Mounts']
    assert not info['HostConfig']['PortBindings']
    provenance = {k: info[k] for k in ['Id', 'Name', 'Image', 'Created', 'Platform', 'Path', 'Args', 'Mounts', 'HostConfig']}
    provenance['imageConfig'] = image['Config']
    provenance['imageArchitecture'] = image['Architecture']
    (args.output / 'container.json').write_text(json.dumps(provenance, indent=2) + '\n')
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
