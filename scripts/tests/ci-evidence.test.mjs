import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyCI} from '../verify-ci-evidence.mjs';

const sha = 'a'.repeat(40);
const repo = {full_name: 'yubiefood-id/yubie-platform'};
function fixture() {
  const run = {id: 19, workflow_id: 2, path: '.github/workflows/ci.yml', repository: repo,
    head_repository: repo, head_branch: 'main', event: 'push', head_sha: sha,
    run_attempt: 1, status: 'completed', conclusion: 'success'};
  const jobs = ['quality','security','persistence','browser','containers'].map(name =>
    ({name, run_id: 19, head_sha: sha, run_attempt: 1, status: 'completed', conclusion: 'success'}));
  return {run, jobs};
}
test('five distinct successful jobs on the trusted main push', () => {
  assert.equal(verifyCI(fixture(), sha, 2), true);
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
  'mixed attempt': x => x.jobs[2].run_attempt++,
  'mixed SHA': x => x.jobs[1].head_sha = 'c'.repeat(40),
  'skipped': x => x.jobs[1].conclusion = 'skipped',
  'failed run': x => x.run.conclusion = 'failure',
  'pending': x => x.jobs[2].status = 'in_progress',
})) test('reject '+name, () => {
  const x = fixture();
  change(x);
  assert.throws(() => verifyCI(x, sha, 2));
});
