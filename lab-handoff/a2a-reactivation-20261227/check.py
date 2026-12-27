import argparse
import hashlib
import json
import pathlib
import subprocess
import tarfile
import time
import uuid

ROOT=pathlib.Path(__file__).resolve().parent
p=argparse.ArgumentParser()
p.add_argument('action',choices=['init','sync','run','cleanup'])
p.add_argument('--variant',default='recovery')
p.add_argument('--source',default='repo')
p.add_argument('--label',default='check')
p.add_argument('command',nargs='*')
a=p.parse_args()
out=ROOT/'checks'/a.variant
out.mkdir(parents=True,exist_ok=True)
def docker(*args):return subprocess.check_output(['docker',*args],text=True)
def save(name,value):(out/name).write_text(json.dumps(value,indent=2)+'\n')
if a.action=='init':
    assert not (out/'container.json').exists()
    image=json.loads((ROOT/'runtime-preparation/result.json').read_text())['image']
    cid=docker('run','-d','--name','a2a-integration-'+a.variant+'-'+uuid.uuid4().hex[:8],
        '--network','none','--user','node','--workdir','/work','--memory','8g','--memory-swap','10g',
        '--cpus','2','--pids-limit','1024','--cap-drop','ALL','--security-opt','no-new-privileges',
        '--env','NODE_OPTIONS=--max-old-space-size=6144','--entrypoint','sh',image,'-c','sleep infinity').strip()
    inspected=json.loads(docker('inspect',cid))[0]
    assert not inspected['Mounts'] and not inspected['HostConfig']['PortBindings']
    assert inspected['HostConfig']['NetworkMode']=='none'
    assert all(v.split('=',1)[0] in {'PATH','NODE_VERSION','YARN_VERSION','NODE_OPTIONS'} for v in inspected['Config']['Env'])
    save('container.json',{'id':cid,'image':image,'mounts':[],'ports':[],'network':'none'})
    print(cid)
else:
    cid=json.loads((out/'container.json').read_text())['id']
if a.action=='sync':
    source=ROOT/a.source
    base=json.loads((ROOT/'metadata.json').read_text())['main']
    paths=subprocess.check_output(['git','-C',str(source),'diff','--name-only',base],text=True).splitlines()
    hashes={}
    removed=[]
    with tarfile.open(out/'overlay.tar','w') as archive:
        for path in paths:
            file=source/path
            if not file.exists():removed.append(path);continue
            archive.add(file,arcname=path,recursive=False)
            hashes[path]=hashlib.sha256(file.read_bytes()).hexdigest()
    save('overlay.json',{'base':base,'files':hashes,'removed':removed})
    docker('cp',str(out/'overlay.tar'),cid+':/tmp/overlay.tar')
    docker('exec',cid,'tar','-xf','/tmp/overlay.tar','-C','/work')
    if removed:docker('exec',cid,'rm','--',*['/work/'+path for path in removed])
    print(json.dumps({'synced':len(hashes),'removed':removed}))
if a.action=='run':
    start=time.monotonic()
    command=a.command
    assert command
    label=a.label+'-'+time.strftime('%H%M%S')
    with (out/(label+'.stdout')).open('wb') as stdout,(out/(label+'.stderr')).open('wb') as stderr:
        result=subprocess.run(['docker','exec',cid,*command],stdout=stdout,stderr=stderr,timeout=2400)
    info={'command':command,'exitCode':result.returncode,'seconds':round(time.monotonic()-start,3)}
    save(label+'.json',info)
    print(json.dumps({'label':label,**info}),flush=True)
    raise SystemExit(result.returncode)
if a.action=='cleanup':
    docker('rm','--force',cid)
    save('cleanup.json',{'removed':cid})
    print('Removed '+cid)
