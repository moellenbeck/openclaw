#!/usr/bin/env python3
"""Cold-install and verify the fixed Gateway using public inputs; host stdlib only."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import signal
import subprocess
import sys
import tarfile
import time
import urllib.request
import uuid

HERE = Path(__file__).resolve().parent
PACKAGE = HERE.parent
INPUTS = json.loads((HERE / 'inputs.json').read_text())
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path, required=True, help='New directory; existing paths are refused')
args = parser.parse_args()
OUT = args.output.resolve()
OUT.mkdir(parents=True, exist_ok=False)
BUILD = OUT / 'build'
BUILD.mkdir()
cid = None
image = None
tag = 'a2a-public-replay:' + uuid.uuid4().hex[:12]

def save(path, value):
    path.write_text(json.dumps(value, indent=2) + '\n')

def docker(*command):
    return subprocess.run(['docker', *command], capture_output=True, text=True, check=True, timeout=300).stdout

def step(name, command, timeout=1800):
    print(json.dumps({'step': name, 'status': 'started'}), flush=True)
    start = time.monotonic()
    with (BUILD / (name + '.stdout')).open('w') as stdout, (BUILD / (name + '.stderr')).open('w') as stderr:
        try:
            with subprocess.Popen(command, stdout=stdout, stderr=stderr) as child:
                try:
                    returncode = child.wait(timeout=timeout)
                except BaseException:
                    child.terminate()
                    try:
                        child.wait(timeout=45)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait()
                    raise
        except subprocess.TimeoutExpired:
            save(BUILD / (name + '.json'), {'command': command, 'timeoutSeconds': timeout})
            raise
        except KeyboardInterrupt:
            save(BUILD / (name + '.json'), {'command': command, 'interrupted': True})
            raise
    record = {'command': command, 'exitCode': returncode, 'seconds': round(time.monotonic() - start, 3)}
    save(BUILD / (name + '.json'), record)
    print(json.dumps({'step': name, **record}), flush=True)
    if returncode:
        raise subprocess.CalledProcessError(returncode, command)

def interrupted(signum, frame):
    raise KeyboardInterrupt('Signal ' + str(signum))

signal.signal(signal.SIGTERM, interrupted)

def protected_labs():
    names = docker('ps', '-a', '--format', '{{.Names}}').splitlines()
    results = []
    for name in sorted(n for n in names if n.startswith(('openclaw-a2a-lab-', 'openclaw-a2a-raw-'))):
        entry = json.loads(docker('inspect', name))[0]
        results.append({'id': entry['Id'], 'name': entry['Name'], 'image': entry['Image'], 'status': entry['State']['Status'], 'startedAt': entry['State']['StartedAt'], 'finishedAt': entry['State']['FinishedAt']})
    return results

try:
    info = json.loads(docker('info', '--format', '{{json .}}'))
    if info['OSType'] != 'linux' or info['Architecture'] not in ('aarch64', 'arm64'):
        raise RuntimeError('This qualified recipe requires a Linux arm64 Docker engine; no emulated-platform claim.')
    save(OUT / 'protected-lab-before.json', protected_labs())
    save(OUT / 'inputs.json', INPUTS)
    save(OUT / 'recipe-sha256.json', {str(p.relative_to(PACKAGE)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(PACKAGE.rglob('*')) if p.is_file() and ('reproduction' in p.parts or 'harness' in p.parts)})
    archive = OUT / 'source.tar.gz'
    print(json.dumps({'step': 'public-source-download', 'status': 'started'}), flush=True)
    with urllib.request.urlopen(INPUTS['source']['url'], timeout=180) as response, archive.open('wb') as target:
        while chunk := response.read(1024 * 1024):
            target.write(chunk)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != INPUTS['source']['sha256']:
        raise RuntimeError('Public source archive checksum mismatch')
    files = {}
    with tarfile.open(archive, 'r:gz') as source:
        for member in source:
            parts = PurePosixPath(member.name).parts
            if member.name.startswith('/') or '..' in parts:
                raise RuntimeError('Unsafe archive entry')
            if member.isfile():
                name = '/'.join(parts[1:])
                if not name or name in files:
                    raise RuntimeError('Duplicate or empty archive file')
                files[name] = hashlib.sha256(source.extractfile(member).read()).hexdigest()
    assert len(files) == INPUTS['sourceFiles']
    save(OUT / 'source-manifest.json', {'commit': INPUTS['source']['commit'], 'archiveSha256': digest, 'files': files})
    step('pull-public-node', ['docker', 'pull', '--platform', INPUTS['platform'], INPUTS['nodeImage']])
    base = json.loads(docker('image', 'inspect', INPUTS['nodeImage']))[0]
    assert base['Architecture'] == 'arm64' and not base['Config'].get('Volumes')
    assert all(v.split('=', 1)[0] in {'PATH', 'NODE_VERSION', 'YARN_VERSION'} for v in base['Config'].get('Env', []))
    cid = docker('create', '--name', 'a2a-public-build-' + uuid.uuid4().hex[:12],
        '--label', 'io.openclaw.a2a.public-proof=20261223', '--network', 'bridge', '--user', 'node',
        '--workdir', '/home/node', '--memory', '6g', '--memory-swap', '8g', '--cpus', '2', '--pids-limit', '1024',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--env', 'NODE_OPTIONS=--max-old-space-size=4096',
        '--entrypoint', 'sh', base['Id'], '-c', 'sleep infinity').strip()
    save(BUILD / 'owned-container.json', {'id': cid, 'baseImage': base['Id'], 'tag': tag})
    created = json.loads(docker('inspect', cid))[0]
    assert not created['Mounts'] and not created['HostConfig']['PortBindings'] and not created['HostConfig']['Privileged']
    assert all(v.split('=', 1)[0] in {'PATH', 'NODE_VERSION', 'YARN_VERSION', 'NODE_OPTIONS'} for v in created['Config'].get('Env', [])), 'Unexpected injected container environment'
    docker('start', cid)
    # Root is used only for the empty work-path symlink and Corepack shims, before source execution.
    step('prepare-toolchain', ['docker', 'exec', '--user', 'root', cid, 'sh', '-c', 'ln -s /home/node/source /work && corepack enable'])
    step('fresh-directories', ['docker', 'exec', cid, 'sh', '-c', 'test ! -e /home/node/source && test ! -e /home/node/.cache && test ! -e /home/node/.local && mkdir /home/node/source'])
    for local, remote in [(archive, '/tmp/source.tar.gz'), (OUT / 'source-manifest.json', '/tmp/reset-source-manifest.json'), (HERE / 'verify-source.mjs', '/tmp/verify-source.mjs')]:
        docker('cp', str(local), cid + ':' + remote)
    prefix = ['docker', 'exec', '--workdir', '/work', cid]
    step('extract', prefix + ['tar', '-xzf', '/tmp/source.tar.gz', '--strip-components=1', '-C', '/work'])
    step('source-before', prefix + ['node', '/tmp/verify-source.mjs'])
    step('toolchain', prefix + ['sh', '-c', 'node --version && pnpm --version && uname -sm'])
    versions = (BUILD / 'toolchain.stdout').read_text().splitlines()
    assert versions[:2] == [INPUTS['nodeVersion'], INPUTS['pnpmVersion']]
    step('cold-install', prefix + ['env', 'CI=true', 'pnpm', 'install', '--frozen-lockfile'], timeout=2400)
    asset_code = "import { prepareWorkerDarwinNativeAssets } from './scripts/lib/fs-safe-worker-native-assets.mts'; import { resolveFsSafePackageManifest } from './scripts/lib/fs-safe-windows-helper-asset.mts'; const assets = await prepareWorkerDarwinNativeAssets(process.cwd(), resolveFsSafePackageManifest(process.cwd())); console.log(JSON.stringify(assets.map(({fileName, sha256}) => ({fileName, sha256}))));"
    step('pinned-build-assets', prefix + ['node', '--import', './scripts/tsx.mjs', '--input-type=module', '-e', asset_code])
    docker('network', 'disconnect', 'bridge', cid)
    isolated = json.loads(docker('inspect', cid))[0]
    assert not isolated['NetworkSettings']['Networks'] and not isolated['Mounts'] and not isolated['HostConfig']['PortBindings']
    save(BUILD / 'isolation.json', {'user': 'node', 'mounts': [], 'ports': [], 'networksDuringBuild': [], 'freshDependencies': True, 'publicBaseImage': INPUTS['nodeImage']})
    step('full-build', prefix + ['env', 'GIT_COMMIT=' + INPUTS['source']['commit'], 'pnpm', 'build'])
    step('source-after', prefix + ['node', '/tmp/verify-source.mjs'])
    image = docker('commit', '--change', 'LABEL io.openclaw.a2a.source-commit=' + INPUTS['source']['commit'], cid, tag).strip()
    save(BUILD / 'result.json', {'head': INPUTS['source']['commit'], 'image': image, 'tag': tag, 'baseImage': INPUTS['nodeImage'], 'freshDependencies': True})
finally:
    if cid:
        removed = subprocess.run(['docker', 'rm', '--force', cid], capture_output=True, text=True)
        save(BUILD / 'cleanup.json', {'exitCode': removed.returncode, 'stderr': removed.stderr})
        removed.check_returncode()

for protocol in ['v1', 'legacy']:
    step('runtime-' + protocol, [sys.executable, str(HERE / 'run-proof.py'), '--image', image, '--protocol', protocol,
         '--variant', 'public-cold-build', '--output', str(OUT / 'evidence' / (protocol + '-attempt-1'))], timeout=1300)
step('verify-export', [sys.executable, str(HERE / 'verify.py'), str(OUT)])
print(json.dumps({'success': True, 'output': str(OUT), 'image': image, 'tag': tag, 'shareable': str(OUT / 'shareable')}), flush=True)
