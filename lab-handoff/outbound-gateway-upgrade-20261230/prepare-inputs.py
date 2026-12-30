#!/usr/bin/env python3
"""Download pinned public inputs; no OpenClaw code executes on the host."""
import base64, hashlib, json, urllib.request
from pathlib import Path
root=Path(__file__).resolve().parent
inputs=json.loads((root/'inputs.json').read_text())
stable=json.loads((root/'stable-npm.json').read_text())
for name,url,algorithm,expected in [
 ('candidate.tar.gz',inputs['source']['url'],'sha256',inputs['source']['sha256']),
 ('stable.tgz',stable['dist']['tarball'],'sha512',stable['dist']['integrity'].removeprefix('sha512-'))]:
 path=root/name
 if not path.exists():
  temporary=path.with_suffix(path.suffix+'.part')
  with urllib.request.urlopen(url,timeout=180) as response,temporary.open('xb') as target:
   while chunk:=response.read(1024*1024):target.write(chunk)
  temporary.rename(path)
 raw=hashlib.new(algorithm,path.read_bytes()).digest()
 actual=raw.hex() if algorithm=='sha256' else base64.b64encode(raw).decode()
 if actual!=expected:raise RuntimeError('Checksum mismatch: '+name)
 print(name+': verified')
