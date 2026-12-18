import concurrent.futures,datetime,hashlib,json,pathlib,subprocess
root=pathlib.Path('/home/ubuntu/project/yubie-production-release-3d533079/apps/web/dist/client')
files=sorted(p for p in root.rglob('*') if p.is_file() and p.suffix in ('.js','.css'))
def verify(item):
 origin,path=item;url=origin+'/'+str(path.relative_to(root));r=subprocess.run(['curl','--silent','--show-error','--max-time','30','--write-out','\n%{http_code}|%{content_type}',url],capture_output=True,timeout=35)
 body,_,trailer=r.stdout.rpartition(b'\n');parts=trailer.decode(errors='replace').split('|',1);status=parts[0];mime=parts[1] if len(parts)>1 else '';expected=hashlib.sha256(path.read_bytes()).hexdigest();actual=hashlib.sha256(body).hexdigest();validMime=('javascript' in mime) if path.suffix=='.js' else ('text/css' in mime)
 return {'url':url,'status':status,'exitCode':r.returncode,'contentType':mime,'expectedSha256':expected,'actualSha256':actual,'pass':r.returncode==0 and status=='200' and expected==actual and validMime}
items=[(origin,path) for origin in ('https://yubiefood.com','https://next.yubiefood.com') for path in files]
with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:rows=list(pool.map(verify,items))
result={'atUtc':datetime.datetime.now(datetime.timezone.utc).isoformat(),'sourceSha':'3d5330797d53f5572819c446caf77363eaf6aa3c','scope':'Every sealed client JavaScript/CSS file, including lazy chunks, fetched from both live domains and byte-compared','filesPerDomain':len(files),'checks':len(rows),'passed':sum(x['pass'] for x in rows),'failed':sum(not x['pass'] for x in rows),'results':rows}
pathlib.Path(__file__).with_name('production-assets-20261027.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps({k:v for k,v in result.items() if k!='results'}));raise SystemExit(bool(result['failed']))
