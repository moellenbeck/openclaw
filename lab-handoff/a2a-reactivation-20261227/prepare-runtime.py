import json
import pathlib
import subprocess
import time
import uuid

ROOT = pathlib.Path(__file__).resolve().parent
OUT = ROOT / 'runtime-preparation'
OUT.mkdir(exist_ok=False)
IMAGE = 'sha256:e8bc2eedd0e82fb45a4d9a68aff03d1fbe478fc5794a67d7dc06b72a2caaa2ec'

def docker(*args):
    return subprocess.check_output(['docker', *args], text=True)

def save(name, value):
    (OUT/name).write_text(json.dumps(value, indent=2)+'\n')

def step(name, command, timeout=1800):
    start = time.monotonic()
    with (OUT/(name+'.stdout')).open('wb') as stdout, (OUT/(name+'.stderr')).open('wb') as stderr:
        result = subprocess.run(command, stdout=stdout, stderr=stderr, timeout=timeout)
    data = {'command': command, 'exitCode': result.returncode, 'seconds': round(time.monotonic()-start,3)}
    save(name+'.json', data)
    print(json.dumps({'step':name, **data}), flush=True)
    result.check_returncode()

cid = None
try:
    image = json.loads(docker('image','inspect',IMAGE))[0]
    assert not image['Config'].get('Volumes')
    assert all(v.split('=',1)[0] in {'PATH','NODE_VERSION','YARN_VERSION'} for v in image['Config'].get('Env',[]))
    cid = docker('run','-d','--name','a2a-integration-install-'+uuid.uuid4().hex[:12],
                 '--network','bridge','--user','node','--workdir','/home/node','--memory','8g',
                 '--memory-swap','10g','--cpus','2','--pids-limit','1024','--cap-drop','ALL',
                 '--security-opt','no-new-privileges','--env','NODE_OPTIONS=--max-old-space-size=6144',
                 '--entrypoint','sh',IMAGE,'-c','sleep infinity').strip()
    save('container.json',{'id':cid,'image':IMAGE})
    details=json.loads(docker('inspect',cid))[0]
    assert not details['Mounts'] and not details['HostConfig']['PortBindings']
    step('toolchain-setup',['docker','exec','--user','root',cid,'sh','-c','ln -s /home/node/source /work && corepack enable'])
    docker('exec',cid,'mkdir','/home/node/source')
    docker('cp',str(ROOT/'main-source.tar'),cid+':/tmp/main-source.tar')
    prefix=['docker','exec','--workdir','/work',cid]
    step('extract',prefix+['tar','-xf','/tmp/main-source.tar','-C','/work'])
    step('toolchain',prefix+['sh','-c','node --version && pnpm --version && uname -sm'])
    step('install',prefix+['env','CI=true','pnpm','install','--frozen-lockfile'])
    assets="import { prepareWorkerDarwinNativeAssets } from './scripts/lib/fs-safe-worker-native-assets.mts'; import { resolveFsSafePackageManifest } from './scripts/lib/fs-safe-windows-helper-asset.mts'; const assets = await prepareWorkerDarwinNativeAssets(process.cwd(), resolveFsSafePackageManifest(process.cwd())); console.log(JSON.stringify(assets.map(({fileName, sha256}) => ({fileName, sha256}))));"
    step('pinned-build-assets',prefix+['node','--import','./scripts/tsx.mjs','--input-type=module','-e',assets])
    docker('network','disconnect','bridge',cid)
    details=json.loads(docker('inspect',cid))[0]
    assert not details['NetworkSettings']['Networks']
    tag='a2a-integration:main-2a4db244e616-20261227'
    image_id=docker('commit',cid,tag).strip()
    save('result.json',{'image':image_id,'tag':tag,'main':'2a4db244e616540c3ee89c7478e48a1b0bc8c9fd','networkAfterInstall':[]})
    print(json.dumps({'image':image_id,'tag':tag}),flush=True)
finally:
    if cid:
        result=subprocess.run(['docker','rm','--force',cid],capture_output=True,text=True)
        save('cleanup.json',{'exitCode':result.returncode,'stderr':result.stderr})
        result.check_returncode()
