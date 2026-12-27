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
// list per endpoint, so a changed host, repository or query string fails the
// test, and it records which endpoints it served.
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
const accept = (label, path) => {
  if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(['api','--hostname','github.com',repo+path])) {
    console.error('Unexpected gh arguments: '+JSON.stringify(process.argv.slice(2)));
    process.exit(1);
  }
  fs.appendFileSync(process.env.CI_EVIDENCE_SERVED, label+'\\n');
};
if (request === repo+'actions/workflows/ci.yml') { accept('workflow','actions/workflows/ci.yml'); console.log(JSON.stringify(fixture.workflow)); }
else if (request === repo+'actions/workflows/ci.yml/runs?head_sha='+fixture.sha+'&branch=main&event=push&per_page=100') {
  accept('discovery','actions/workflows/ci.yml/runs?head_sha='+fixture.sha+'&branch=main&event=push&per_page=100');
  console.log(JSON.stringify(fixture.selection));
}
else if (request === repo+'actions/runs/19/attempts/1/jobs?per_page=100') { accept('jobs','actions/runs/19/attempts/1/jobs?per_page=100'); console.log(JSON.stringify(fixture.page)); }
else if (request === repo+'actions/runs/19') {
  accept('run','actions/runs/19');
  const reads = fs.existsSync(process.env.CI_EVIDENCE_STATE) ? Number(fs.readFileSync(process.env.CI_EVIDENCE_STATE,'utf8')) : 0;
  fs.writeFileSync(process.env.CI_EVIDENCE_STATE, String(reads+1));
  console.log(JSON.stringify(fixture.runReads[Math.min(reads, fixture.runReads.length-1)]));
}
else if (request === repo+'branches/main') { accept('main','branches/main'); console.log(JSON.stringify({commit:{sha:fixture.main}})); }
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
    data.runReads ??= [data.run,data.latest];
    const result = spawnSync(process.execPath,[script,...options],{
      encoding:'utf8',env:{...process.env,PATH:dir+delimiter+process.env.PATH,
        CI_EVIDENCE_FIXTURE:JSON.stringify(data),CI_EVIDENCE_STATE:state,CI_EVIDENCE_SERVED:served}});
    return {...result, served: existsSync(served) ? readFileSync(served,'utf8').trim().split('\n') : []};
  };
  const good = execute(() => {}, sha);
  assert.equal(good.status,0,good.stderr);
  assert.match(good.stdout,/run 19 attempt 1/);
  assert.deepEqual(good.served,['workflow','discovery','run','jobs','run','main']);
  // An explicit run ID must skip discovery, not merely exit 0.
  const explicit = execute(x => {x.selection = {total_count:0,workflow_runs:[]};}, sha, '19');
  assert.equal(explicit.status,0,explicit.stderr);
  assert.match(explicit.stdout,/run 19 attempt 1/);
  assert.deepEqual(explicit.served,['workflow','run','jobs','run','main']);
  for (const [options, change, pattern] of [
    [[], x => x.page.jobs[2].name='quality', /ambiguous or unsuccessful job/],
    [[], x => x.page.jobs[2].run_attempt=2, /ambiguous or unsuccessful job/],
    [[], x => x.page.total_count++, /Incomplete jobs page/],
    [[], x => x.selection.total_count=0, /Missing or ambiguous/],
    [[], x => x.selection.total_count=2, /Missing or ambiguous/],
    [[], x => x.latest.run_attempt++, /attempt changed/],
    [[], x => x.main='b'.repeat(40), /Main advanced/],
    [[], x => x.run.head_sha='b'.repeat(40), /Invalid main CI run/],
    [[], x => x.workflow.id=8, /Invalid main CI run/],
    [[], x => {x.run.conclusion='failure'; x.latest.conclusion='failure';}, /Invalid main CI run/],
    // A run that is not completed is refused at once unless a wait was asked for.
    [[], x => {x.runReads=[{...x.run,status:'in_progress',conclusion:null}];}, /Invalid main CI run/],
    [['--wait=0'], () => {}, /Usage:/],
    [['--wait=x'], () => {}, /Usage:/],
  ]) {
    const bad = execute(change, sha, ...options);
    assert.notEqual(bad.status,0,bad.stdout);
    assert.match(bad.stderr,pattern);
  }
  // A usage error is raised before any API call.
  assert.deepEqual(execute(() => {}, sha, '--wait=0').served, []);
  // --wait polls the exact run until it completes, then verifies the same evidence.
  const waited = execute(x => {x.runReads=[{...x.run,status:'in_progress',conclusion:null},x.run,x.latest];}, sha, '--wait=1');
  assert.equal(waited.status,0,waited.stderr);
  assert.match(waited.stdout,/run 19 attempt 1/);
  assert.deepEqual(waited.served,['workflow','discovery','run','run','jobs','run','main']);
  // The wait is bounded: a run still in progress at the deadline is refused before any job is read.
  const late = execute(x => {x.runReads=[{...x.run,status:'in_progress',conclusion:null}];}, sha, '--wait=1');
  assert.notEqual(late.status,0,late.stdout);
  assert.match(late.stderr,/did not complete within 1 seconds/);
  assert.deepEqual(late.served.slice(0,3),['workflow','discovery','run']);
  assert.ok(late.served.length >= 4 && late.served.slice(2).every(label => label === 'run'), late.served.join(','));
});
