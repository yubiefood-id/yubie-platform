// Read-only qualification check. Run from a trusted checkout. Does not publish or approve.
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
        job.run_attempt !== run.run_attempt || job.status !== 'completed' || job.conclusion !== 'success')
      throw Error('Missing, ambiguous or unsuccessful job on this attempt: '+name);
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [sha, id] = process.argv.slice(2);
  if (!/^[0-9a-f]{40}$/.test(sha) || !/^[1-9][0-9]*$/.test(id))
    throw Error('Expected full main SHA and numeric Actions run ID');
  const api = path => JSON.parse(execFileSync('gh', ['api','--hostname','github.com','repos/'+repository+'/'+path],
    {encoding:'utf8',maxBuffer: 8 * 1024 * 1024}));
  const workflow = api('actions/workflows/ci.yml');
  const run = api('actions/runs/'+id);
  if (String(run.id) !== id) throw Error('Run identity changed');
  const page = api('actions/runs/'+id+'/jobs?filter=latest&per_page=100');
  if (page.total_count !== page.jobs.length) throw Error('Incomplete jobs page');
  verifyCI({run,jobs:page.jobs},sha,workflow.id);
  if (api('branches/main').commit.sha !== sha) throw Error('Main advanced');
  console.log('Verified CI evidence for '+sha+' run '+id+' attempt '+run.run_attempt);
}
