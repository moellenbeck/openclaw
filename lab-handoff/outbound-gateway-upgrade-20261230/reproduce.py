#!/usr/bin/env python3
"""Repeat exact-head Gateway and stable-upgrade proof in a new directory."""
import argparse
import json
from pathlib import Path
import shutil
import signal
import subprocess
import sys

package=Path(__file__).resolve().parent
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output',type=Path,required=True)
args=parser.parse_args()
files=['inputs.json','stable-npm.json','prepare-inputs.py','build.py','verify-source.mjs','run-proof.py','verify.py','harness/run.mjs','harness/replay-probe.ts']
for file in files:
    if not (package/file).is_file():raise RuntimeError('Missing proof file: '+file)
out=args.output.resolve()
out.mkdir(parents=True,exist_ok=False)
work=out/'work'
work.mkdir()
for file in files:
    target=work/file
    target.parent.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(package/file,target)

def interrupted(signum,frame):
    raise KeyboardInterrupt('Signal '+str(signum))
signal.signal(signal.SIGTERM,interrupted)

def run(script,*arguments):
    with subprocess.Popen([sys.executable,str(work/script),*map(str,arguments)]) as child:
        try:
            code=child.wait()
        except BaseException:
            child.terminate()
            try:child.wait(timeout=55)
            except subprocess.TimeoutExpired:
                child.kill();child.wait()
            raise
    if code:raise RuntimeError(script+' failed; inspect retained output')

run('prepare-inputs.py')
run('build.py','--output',work/'build-attempt-1')
image=json.loads((work/'build-attempt-1/build/result.json').read_text())['image']
for scenario,protocol,upgrade in [('v1','v1',False),('legacy','legacy',False),('legacy-no-id','legacy-no-id',False),('upgrade','legacy-no-id',True)]:
    flags=['--upgrade'] if upgrade else []
    run('run-proof.py','--image',image,'--protocol',protocol,'--output',work/'evidence'/(scenario+'-attempt-1'),*flags)
run('verify.py')
print(json.dumps({'success':True,'results':str(work/'handoff/results.json'),'image':image}))
