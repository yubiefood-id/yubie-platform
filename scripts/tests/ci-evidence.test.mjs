import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyCI, selectRunId} from '../verify-ci-evidence.mjs';

const sha = 'a'.repeat(40);
const repo = {full_name: 'yubiefood-id/yubie-platform'};
function fixture() {
  const run = {id: 19, workflow_id: 2, path: '.github/workflows/ci.yml', repository: repo,
    head_repository: repo, head_branch: 'main', event: 'push', head_sha: sha,
    run_attempt: 1, status: 'completed', conclusion: 'success'};
  const jobs = ['quality','security','persistence','browser','containers'].map(name =>
    ({name, run_id: 19, head_sha: sha, status: 'completed', conclusion: 'success'}));
  return {run, jobs};
}
test('five distinct successful jobs on the trusted main push', () => {
  assert.equal(verifyCI(fixture(), sha, 2), true);
});
test('accept a matching optional job attempt', () => {
  const x = fixture();
  x.jobs[0].run_attempt = x.run.run_attempt;
  assert.equal(verifyCI(x, sha, 2), true);
});
for (const [name, change] of Object.entries({
  'duplicate substitutes for persistence': x => x.jobs[2].name = 'quality',
  'ambiguous duplicate': x => x.jobs.push(x.jobs[1]),
  'missing job': x => x.jobs.pop(),
  'wrong workflow': x => x.run.workflow_id++,
  'wrong path': x => x.run.path = '.github/workflows/other.yml',
  'fork': x => x.run.head_repository = {full_name:'other/project'},
  'wrong branch': x => x.run.head_branch = 'other',
  'wrong event': x => x.run.event = 'pull_request',
  'wrong SHA': x => x.run.head_sha = 'b'.repeat(40),
  'mixed run': x => x.jobs[0].run_id++,
  'mixed attempt': x => x.jobs[2].run_attempt = 2,
  'malformed explicit attempt': x => x.jobs[2].run_attempt = null,
  'mixed SHA': x => x.jobs[1].head_sha = 'c'.repeat(40),
  'skipped': x => x.jobs[1].conclusion = 'skipped',
  'failed run': x => x.run.conclusion = 'failure',
  'pending': x => x.jobs[2].status = 'in_progress',
})) test('reject '+name, () => {
  const x = fixture();
  change(x);
  assert.throws(() => verifyCI(x, sha, 2));
});


// Discovery does not filter by status, so ambiguity reaches the count check and
// the sole run's conclusion is judged by verification.
test('select a sole run whatever its conclusion; verification decides', () => {
  const failed = {...fixture().run, conclusion: 'failure'};
  assert.equal(selectRunId({total_count:1,workflow_runs:[failed]}), '19');
});
test('select exactly one complete CI run', () => {
  assert.equal(selectRunId({total_count:1,workflow_runs:[fixture().run]}), '19');
});
for (const [name, page] of Object.entries({
  'missing run': {total_count:0,workflow_runs:[]},
  'multiple runs': {total_count:2,workflow_runs:[fixture().run,{...fixture().run,id:20}]},
  'truncated result': {total_count:2,workflow_runs:[fixture().run]},
  'invalid run ID': {total_count:1,workflow_runs:[{id:0}]},
  'success plus failed run': {total_count:2,workflow_runs:[fixture().run,{...fixture().run,id:20,conclusion:'failure'}]},
  'success plus cancelled run': {total_count:2,workflow_runs:[fixture().run,{...fixture().run,id:20,conclusion:'cancelled'}]},
  'success plus pending run': {total_count:2,workflow_runs:[fixture().run,{...fixture().run,id:20,status:'in_progress',conclusion:null}]},
})) test('reject selection '+name, () => assert.throws(() => selectRunId(page)));

// Exercise the actual CLI entry point used by the release workflow, without
// contacting GitHub or publishing anything. The stub accepts one exact argument
// list per endpoint, so a changed host, repository, path or query string fails
// the test. It records each endpoint it answered, as "label path".
test('release workflow CLI discovers and verifies exact-attempt evidence', async t => {
  const {mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join, delimiter} = await import('node:path');
  const {spawnSync} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'yubie-ci-evidence-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const state = join(dir,'state'), served = join(dir,'served');
  writeFileSync(join(dir,'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const fixture = JSON.parse(process.env.CI_EVIDENCE_FIXTURE);
const repo = 'repos/yubiefood-id/yubie-platform/';
const request = process.argv.at(-1);
const check = path => {
  if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(['api','--hostname','github.com',repo+path])) {
    console.error('Unexpected gh arguments: '+JSON.stringify(process.argv.slice(2)));
    process.exit(1);
  }
};
const answer = (label, path, body) => { fs.appendFileSync(process.env.CI_EVIDENCE_SERVED, label+' '+path+'\\n'); console.log(JSON.stringify(body)); };
const discovery = 'actions/workflows/ci.yml/runs?head_sha='+fixture.sha+'&branch=main&event=push&per_page=100';
const runPath = 'actions/runs/'+fixture.runId;
const jobsPath = runPath+'/attempts/'+fixture.attempt+'/jobs?per_page=100';
if (request === repo+'actions/workflows/ci.yml') { check('actions/workflows/ci.yml'); answer('workflow','actions/workflows/ci.yml',fixture.workflow); }
else if (request === repo+discovery) { check(discovery); answer('discovery',discovery,fixture.selection); }
else if (request === repo+jobsPath) { check(jobsPath); answer('jobs',jobsPath,fixture.page); }
else if (request === repo+runPath) {
  check(runPath);
  const reads = fs.existsSync(process.env.CI_EVIDENCE_STATE) ? Number(fs.readFileSync(process.env.CI_EVIDENCE_STATE,'utf8')) : 0;
  fs.writeFileSync(process.env.CI_EVIDENCE_STATE, String(reads+1));
  const delay = (fixture.runDelayMs ?? [])[reads] ?? 0;
  if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
  answer('run',runPath,fixture.runReads[Math.min(reads, fixture.runReads.length-1)]);
}
else if (request === repo+'branches/main') { check('branches/main'); answer('main','branches/main',{commit:{sha:fixture.main}}); }
else { console.error('Unexpected endpoint: '+request); process.exit(1); }
`, {mode:0o700});
  const script = fileURLToPath(new URL('../verify-ci-evidence.mjs',import.meta.url));
  const execute = (change = () => {}, ...options) => {
    rmSync(state,{force:true}); rmSync(served,{force:true});
    const {run,jobs} = fixture();
    // The workflow ID comes from this fixture, so a script that stops comparing
    // against the fetched workflow fails here.
    const data = {sha, workflow:{id:7}, run:{...run,workflow_id:7}, latest:{...run,workflow_id:7},
      page:{total_count:jobs.length,jobs}, selection:{total_count:1,workflow_runs:[{...run,workflow_id:7}]}, main:sha};
    change(data);
    // The run ID and the attempt come from the data too, so the stub's exact
    // paths follow the fixture and nothing is fixed to run 19 attempt 1.
    data.runId = data.run.id; data.attempt = data.run.run_attempt;
    data.runReads ??= [data.run,data.latest];
    const result = spawnSync(process.execPath,[script,...options],{
      encoding:'utf8',env:{...process.env,PATH:dir+delimiter+process.env.PATH,
        CI_EVIDENCE_FIXTURE:JSON.stringify(data),CI_EVIDENCE_STATE:state,CI_EVIDENCE_SERVED:served}});
    const answered = existsSync(served) ? readFileSync(served,'utf8').trim().split('\n').filter(Boolean) : [];
    return {...result, answered, labels: answered.map(line => line.split(' ')[0])};
  };
  const inProgress = run => ({...run, status: 'in_progress', conclusion: null});
  const good = execute(() => {}, sha);
  assert.equal(good.status,0,good.stderr);
  assert.match(good.stdout,/run 19 attempt 1/);
  assert.deepEqual(good.answered,[
    'workflow actions/workflows/ci.yml',
    'discovery actions/workflows/ci.yml/runs?head_sha='+sha+'&branch=main&event=push&per_page=100',
    'run actions/runs/19',
    'jobs actions/runs/19/attempts/1/jobs?per_page=100',
    'run actions/runs/19',
    'main branches/main']);
  // An explicit run ID must skip discovery, not merely exit 0.
  const explicit = execute(x => {x.selection = {total_count:0,workflow_runs:[]};}, sha, '19');
  assert.equal(explicit.status,0,explicit.stderr);
  assert.match(explicit.stdout,/run 19 attempt 1/);
  assert.deepEqual(explicit.labels,['workflow','run','jobs','run','main']);
  for (const [change, pattern] of [
    [x => x.page.jobs[2].name='quality', /ambiguous or unsuccessful job/],
    [x => x.page.jobs[2].run_attempt=2, /ambiguous or unsuccessful job/],
    [x => x.page.total_count++, /Incomplete jobs page/],
    [x => x.selection.total_count=0, /Missing or ambiguous/],
    [x => x.selection.total_count=2, /Missing or ambiguous/],
    [x => x.latest.run_attempt++, /attempt changed/],
    [x => x.main='b'.repeat(40), /Main advanced/],
    [x => x.run.head_sha='b'.repeat(40), /Invalid main CI run/],
    [x => x.workflow.id=8, /Invalid main CI run/],
    [x => {x.run.conclusion='failure'; x.latest.conclusion='failure';}, /Invalid main CI run/],
    // A run that is not completed is refused at once unless a wait was asked for.
    [x => {x.runReads=[inProgress(x.run)];}, /Invalid main CI run/],
  ]) {
    const bad = execute(change, sha);
    assert.notEqual(bad.status,0,bad.stdout);
    assert.match(bad.stderr,pattern);
  }
  // A different run ID at a later attempt is verified through its own exact paths.
  const later = x => {
    x.run.id = 27; x.run.run_attempt = 3; x.latest = {...x.run};
    x.page.jobs = x.page.jobs.map(job => ({...job, run_id: 27, run_attempt: 3}));
    x.selection = {total_count:1, workflow_runs:[{...x.run}]};
  };
  const other = execute(later, sha);
  assert.equal(other.status,0,other.stderr);
  assert.match(other.stdout,/run 27 attempt 3/);
  assert.deepEqual(other.answered,[
    'workflow actions/workflows/ci.yml',
    'discovery actions/workflows/ci.yml/runs?head_sha='+sha+'&branch=main&event=push&per_page=100',
    'run actions/runs/27',
    'jobs actions/runs/27/attempts/3/jobs?per_page=100',
    'run actions/runs/27',
    'main branches/main']);
  const stale = execute(x => {later(x); x.page.jobs[1].run_attempt = 1;}, sha);
  assert.notEqual(stale.status,0,stale.stdout);
  assert.match(stale.stderr,/ambiguous or unsuccessful job/);
  // The parser refuses a repeated option, a malformed option and any surplus argument, before any API call.
  for (const options of [['--wait=0'], ['--wait=x'], ['--wait'], ['--wait=1','--wait=1'], ['--wait=1','--wait=2'], ['19','extra'], ['--wait=1','19','extra']]) {
    const bad = execute(() => {}, sha, ...options);
    assert.notEqual(bad.status,0,bad.stdout);
    assert.match(bad.stderr,/Usage:/);
    assert.deepEqual(bad.answered,[],options.join(' '));
  }
  // --wait accepts a run that completes within the budget, polling the exact run.
  const waited = execute(x => {x.runReads=[inProgress(x.run),x.run,x.latest];}, sha, '--wait=5');
  assert.equal(waited.status,0,waited.stderr);
  assert.match(waited.stdout,/run 19 attempt 1/);
  assert.deepEqual(waited.answered,[
    'workflow actions/workflows/ci.yml',
    'discovery actions/workflows/ci.yml/runs?head_sha='+sha+'&branch=main&event=push&per_page=100',
    'run actions/runs/19',
    'run actions/runs/19',
    'jobs actions/runs/19/attempts/1/jobs?per_page=100',
    'run actions/runs/19',
    'main branches/main']);
  // A run that is already completed is accepted at once, with the same calls as without --wait.
  const finished = execute(() => {}, sha, '--wait=5');
  assert.equal(finished.status,0,finished.stderr);
  assert.deepEqual(finished.answered,good.answered);
  // The wait is bounded. A poll that cannot answer before the deadline is cut off,
  // its answer is never read, and nothing is requested after it.
  const late = execute(x => {x.runReads=[inProgress(x.run)]; x.runDelayMs=[0,1500];}, sha, '--wait=1');
  assert.notEqual(late.status,0,late.stdout);
  assert.match(late.stderr,/did not complete within 1 seconds/);
  assert.deepEqual(late.answered,[
    'workflow actions/workflows/ci.yml',
    'discovery actions/workflows/ci.yml/runs?head_sha='+sha+'&branch=main&event=push&per_page=100',
    'run actions/runs/19']);
});
