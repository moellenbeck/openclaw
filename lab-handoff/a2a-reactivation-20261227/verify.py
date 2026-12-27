import pathlib,subprocess,json,argparse,time
root=pathlib.Path(__file__).resolve().parent
p=argparse.ArgumentParser();p.add_argument('variant');p.add_argument('action',choices=['format','lint','lint-syntax','types']);a=p.parse_args()
source=root/('repo' if a.variant=='recovery' else a.variant)
output=root/'checks'/a.variant
cid=json.loads((output/'container.json').read_text())['id']
paths=subprocess.check_output(['git','-C',str(source),'diff','--name-only','2a4db244e616540c3ee89c7478e48a1b0bc8c9fd'],text=True).splitlines()
if a.action=='format':
 paths=[x for x in paths if x.endswith(('.ts','.mjs','.md','.json'))]
 command=['env','OPENCLAW_FORMAT_TOOL=oxfmt','node','scripts/run-format.mts','--write',*paths]
else:
 paths=[x for x in paths if x.endswith(('.ts','.mjs'))]
 config={'extends':'./tsconfig.json','compilerOptions':{'rootDir':'.'},'include':[x for x in paths if x.endswith('.ts')]+['src/**/*.d.ts','test/**/*.d.ts'],'exclude':['node_modules','dist','dist-runtime','**/dist/**','**/*.test-compat.d.ts']}
 (output/'focused-tsconfig.json').write_text(json.dumps(config,indent=2)+'\n')
 subprocess.run(['docker','cp',str(output/'focused-tsconfig.json'),cid+':/work/tsconfig.a2a-integration.json'],check=True,capture_output=True)
 environment=['env','OPENCLAW_LINT_TOOL=oxlint','OPENCLAW_TYPECHECKER=tsgo','GOMEMLIMIT=6GiB','GOGC=70']
 if a.action in ('lint','lint-syntax'):
  command=environment+['node','scripts/run-oxlint.mjs','--openclaw-focused-config',*(['--type-aware'] if a.action=='lint' else []),'--tsconfig','tsconfig.a2a-integration.json','--report-unused-disable-directives-severity','error','--threads=1',*paths]
 else:
  command=environment+['node','scripts/run-tsgo.mjs','--project','tsconfig.a2a-integration.json','--noEmit','--pretty','false']

start=time.monotonic();label=a.action+'-'+time.strftime('%H%M%S')
with (output/(label+'.stdout')).open('wb') as stdout,(output/(label+'.stderr')).open('wb') as stderr:
 result=subprocess.run(['docker','exec',cid,*command],stdout=stdout,stderr=stderr,timeout=1800)
info={'command':command,'exitCode':result.returncode,'seconds':round(time.monotonic()-start,3)}
(output/(label+'.json')).write_text(json.dumps(info,indent=2)+'\n')
print(json.dumps(info),flush=True)
if a.action=='format' and result.returncode==0:
 for path in paths:subprocess.run(['docker','cp',cid+':/work/'+path,str(source/path)],check=True,capture_output=True)
raise SystemExit(result.returncode)
