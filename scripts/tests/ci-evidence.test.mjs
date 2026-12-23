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

// Release publication may discover a run only when the response identifies one unambiguous candidate.
test('select exactly one complete CI run', () => {
  assert.equal(selectRunId({total_count:1,workflow_runs:[fixture().run]}), '19');
});
for (const [name, page] of Object.entries({
  'missing run': {total_count:0,workflow_runs:[]},
  'multiple runs': {total_count:2,workflow_runs:[fixture().run,{...fixture().run,id:20}]},
  'truncated result': {total_count:2,workflow_runs:[fixture().run]},
  'invalid run ID': {total_count:1,workflow_runs:[{id:0}]},
})) test('reject selection '+name, () => assert.throws(() => selectRunId(page)));

// Exercise the actual CLI entry point used by the release workflow, without
// contacting GitHub or publishing anything. The fixture rejects unknown API calls.
test('release workflow CLI discovers and verifies exact-attempt evidence', async t => {
  const {mkdtempSync, writeFileSync, rmSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join, delimiter} = await import('node:path');
  const {spawnSync} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'yubie-ci-evidence-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const state = join(dir,'state');
  writeFileSync(join(dir,'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const path = process.argv.at(-1);
const fixture = JSON.parse(process.env.CI_EVIDENCE_FIXTURE);
const state = process.env.CI_EVIDENCE_STATE;
if (path.endsWith('actions/workflows/ci.yml')) console.log(JSON.stringify({id:2}));
else if (path.includes('actions/workflows/ci.yml/runs?')) console.log(JSON.stringify(fixture.selection));
else if (path.endsWith('actions/runs/19/attempts/1/jobs?per_page=100')) console.log(JSON.stringify(fixture.page));
else if (path.endsWith('actions/runs/19')) {
  const second = fs.existsSync(state);
  fs.writeFileSync(state,'read');
  console.log(JSON.stringify(second ? fixture.latest : fixture.run));
} else if (path.endsWith('branches/main')) console.log(JSON.stringify({commit:{sha:fixture.main}}));
else { console.error('Unexpected endpoint: '+path); process.exit(1); }
`, {mode:0o700});
  const script = fileURLToPath(new URL('../verify-ci-evidence.mjs',import.meta.url));
  const execute = (change = () => {}, id) => {
    rmSync(state,{force:true});
    const {run,jobs} = fixture();
    const data = {run,latest:{...run},page:{total_count:jobs.length,jobs},
      selection:{total_count:1,workflow_runs:[run]},main:sha};
    change(data);
    return spawnSync(process.execPath,[script,sha,...(id ? [id] : [])],{
      encoding:'utf8',env:{...process.env,PATH:dir+delimiter+process.env.PATH,
        CI_EVIDENCE_FIXTURE:JSON.stringify(data),CI_EVIDENCE_STATE:state}});
  };
  const good = execute();
  assert.equal(good.status,0,good.stderr);
  assert.match(good.stdout,/run 19 attempt 1/);
  const explicit = execute(x => {x.selection = {total_count:0,workflow_runs:[]};},'19');
  assert.equal(explicit.status,0,explicit.stderr);
  for (const [change, pattern] of [
    [x => x.page.jobs[2].name='quality', /ambiguous or unsuccessful job/],
    [x => x.page.jobs[2].run_attempt=2, /ambiguous or unsuccessful job/],
    [x => x.page.total_count++, /Incomplete jobs page/],
    [x => x.selection.total_count=0, /Missing or ambiguous/],
    [x => x.selection.total_count=2, /Missing or ambiguous/],
    [x => x.latest.run_attempt++, /attempt changed/],
    [x => x.main='b'.repeat(40), /Main advanced/],
  ]) {
    const bad = execute(change);
    assert.notEqual(bad.status,0,bad.stdout);
    assert.match(bad.stderr,pattern);
  }
});
