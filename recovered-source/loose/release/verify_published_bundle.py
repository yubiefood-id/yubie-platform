import hashlib,json,pathlib,re,subprocess,sys,tarfile
folder=pathlib.Path(sys.argv[1]);sha=sys.argv[2];repo=pathlib.Path(sys.argv[3])
assert re.fullmatch(r"[0-9a-f]{40}",sha)
for line in (folder/"SHA256SUMS").read_text().splitlines():
 digest,name=line.split("  ",1);assert name in ("backend.tgz","web.tgz","install_release.py")
 with (folder/name).open("rb") as stream:assert hashlib.file_digest(stream,"sha256").hexdigest()==digest
manifest=json.loads((folder/"release-manifest.json").read_text());assert manifest["sourceSha"]==sha
with tarfile.open(folder/"backend.tgz") as tar:
 members=tar.getmembers();assert len(members)==len(manifest["files"])+1
 assert {m.name for m in members}==set(manifest["files"])|{"release-manifest.json"}
 for m in members:
  assert m.isfile() and m.size<2*1024**2
  data=tar.extractfile(m).read()
  if m.name=="release-manifest.json":assert data==(folder/"release-manifest.json").read_bytes()
  else:
   assert hashlib.sha256(data).hexdigest()==manifest["files"][m.name]
   assert data==subprocess.check_output(["git","show",sha+":"+m.name],cwd=repo)
 assert tar.extractfile("scripts/production/install_release.py").read()==(folder/"install_release.py").read_bytes()
web=folder.parent/"verified-web";assert not web.exists();web.mkdir(mode=0o700)
with tarfile.open(folder/"web.tgz") as tar:
 for m in tar.getmembers():
  path=pathlib.PurePosixPath(m.name);assert m.isfile() and not path.is_absolute() and ".." not in path.parts
  assert m.name=="apps/web/wrangler.prod.jsonc" or m.name.startswith(("apps/web/dist/client/","apps/web/dist/server/"))
  destination=web/m.name;destination.parent.mkdir(parents=True,exist_ok=True);destination.write_bytes(tar.extractfile(m).read())
assert (web/"apps/web/wrangler.prod.jsonc").read_bytes()==subprocess.check_output(["git","show",sha+":apps/web/wrangler.prod.jsonc"],cwd=repo)
subprocess.run(["node","apps/web/scripts/verify-release.mjs",sha,str(web/"apps/web")],cwd=repo,check=True)
with (folder/"web.tgz").open("rb") as stream:assert hashlib.file_digest(stream,"sha256").hexdigest()==manifest["webArtifact"]["archiveSha256"]
print(json.dumps({"result":"VERIFIED_PUBLISHED_BUNDLE","sourceSha":sha,"apiImage":manifest["apiImage"],"workerImage":manifest["workerImage"],"migrationCount":len(manifest["migrations"]),"materialCount":len(manifest["files"]),"manifestSha256":hashlib.sha256((folder/"release-manifest.json").read_bytes()).hexdigest()}))
