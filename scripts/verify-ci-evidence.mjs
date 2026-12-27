// Read-only CI provenance check. Run from a trusted checkout. Does not publish or approve.
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const repository = 'yubiefood-id/yubie-platform';
const required = ['quality','persistence','security','browser','containers'];

export function verifyCI({run, jobs}, sha, workflowId) {
  if (!/^[0-9a-f]{40}$/.test(sha) || !Number.isSafeInteger(workflowId) || workflowId < 1 ||
      !Number.isSafeInteger(run.id) || run.id < 1 || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1 ||
      run.repository?.full_name !== repository || run.head_repository?.full_name !== repository ||
      run.workflow_id !== workflowId || run.path !== '.github/workflows/ci.yml' ||
      run.head_branch !== 'main' || run.event !== 'push' || run.head_sha !== sha ||
      run.status !== 'completed' || run.conclusion !== 'success') throw Error('Invalid main CI run');
  for (const name of required) {
    const matches = jobs.filter(job => job.name === name);
    const [job] = matches;
    if (matches.length !== 1 || job.run_id !== run.id || job.head_sha !== sha ||
        // Attempt identity is provided by the exact-attempt jobs endpoint.
        // GitHub's documented job response can omit run_attempt; reject an
        // explicitly present value if it contradicts the selected attempt.
        (Object.hasOwn(job, 'run_attempt') && job.run_attempt !== run.run_attempt) ||
        job.status !== 'completed' || job.conclusion !== 'success')
      throw Error('Missing, ambiguous or unsuccessful job on this attempt: '+name);
  }
  return true;
}

export function selectRunId(page) {
  // Discovery does not filter by status: a failed, cancelled or pending run for
  // the same SHA is ambiguity, not something a successful run may hide. The
  // sole run found is accepted only if it is completed and successful.
  if (!Array.isArray(page.workflow_runs) || page.total_count !== 1 ||
      page.workflow_runs.length !== 1 || !Number.isSafeInteger(page.workflow_runs[0]?.id) ||
      page.workflow_runs[0].id < 1) throw Error('Missing or ambiguous main CI run');
  return String(page.workflow_runs[0].id);
}

const usage = 'Usage: node scripts/verify-ci-evidence.mjs <full-main-sha> [run-id] [--wait=<seconds>]\n' +
  'Without a run ID, discovery requires exactly one ci.yml main-push run for the SHA.\n' +
  'An explicit run ID skips discovery and that uniqueness check; the supplied run is still\n' +
  'verified against the same repository, workflow, SHA, attempt, job and current-main checks.\n' +
  '--wait polls a run that is not completed yet, for at most that many seconds.';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const wait = args.find(arg => arg.startsWith('--wait'));
  const [sha, requestedId] = args.filter(arg => arg !== wait);
  const waitSeconds = wait === undefined ? 0 : Number(wait.slice('--wait='.length));
  if (!/^[0-9a-f]{40}$/.test(sha) || (requestedId !== undefined && !/^[1-9][0-9]*$/.test(requestedId)) ||
      (wait !== undefined && !/^--wait=[1-9][0-9]{0,5}$/.test(wait)))
    throw Error(usage);
  const api = path => JSON.parse(execFileSync('gh', ['api','--hostname','github.com','repos/'+repository+'/'+path],
    {encoding:'utf8',maxBuffer: 8 * 1024 * 1024}));
  const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const workflow = api('actions/workflows/ci.yml');
  const id = requestedId ?? selectRunId(api('actions/workflows/ci.yml/runs?head_sha='+sha+
    '&branch=main&event=push&per_page=100'));
  let run = api('actions/runs/'+id);
  if (String(run.id) !== id) throw Error('Run identity changed');
  // CI dispatches the release candidate from its last job, so that run is still
  // in progress for a few seconds. Wait for it only when asked, and never past
  // the deadline. The deadline is monotonic, so a wall-clock step cannot
  // lengthen it, and a run that is not completed is never accepted.
  const now = () => performance.now();
  const deadline = now() + waitSeconds * 1000;
  while (run.status !== 'completed' && now() < deadline) {
    sleep(Math.max(0, Math.min(5000, deadline - now())));
    run = api('actions/runs/'+id);
    if (String(run.id) !== id) throw Error('Run identity changed');
  }
  if (run.status !== 'completed' && waitSeconds)
    throw Error('CI run did not complete within '+waitSeconds+' seconds (status '+run.status+')');
  if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) throw Error('Invalid run attempt');
  const page = api('actions/runs/'+id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
  if (page.total_count !== page.jobs.length) throw Error('Incomplete jobs page');
  verifyCI({run,jobs:page.jobs},sha,workflow.id);
  const latestRun = api('actions/runs/'+id);
  if (latestRun.id !== run.id || latestRun.run_attempt !== run.run_attempt)
    throw Error('CI run or attempt changed during verification');
  verifyCI({run:latestRun,jobs:page.jobs},sha,workflow.id);
  if (api('branches/main').commit.sha !== sha) throw Error('Main advanced');
  console.log('Verified CI evidence for '+sha+' run '+id+' attempt '+run.run_attempt);
}
