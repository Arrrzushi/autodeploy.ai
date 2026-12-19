/*
 * The hosted mode with the real job: real Git, Docker, Syft, Trivy and Chrome, a
 * real PostgreSQL, and the same job program the workflow starts. Only GitHub's
 * own part, starting the machine and vouching for it, is played by a stand-in.
 * Needs TEST_DATABASE_URL. Then: npm run hosted-run
 */
import { execFileSync } from 'node:child_process';
import { fakeGitHub, newDatabase, runJob, startSite, type Dispatch } from '../backend/test/hosted-site.ts';
import { exploitedList } from '../backend/src/scan.ts';
import { SAMPLE_REPOS } from '../shared/hosted.ts';
import { DEFAULT_POLICY, thresholdPolicy } from '../shared/policy.ts';
import { readRecord, verifyRecord } from '../shared/record.ts';
import { GATES, type Run, type SignedRecord } from '../shared/types.ts';

const server = process.env.TEST_DATABASE_URL;
if (!server) throw new Error('Set TEST_DATABASE_URL to a PostgreSQL server on which this may create a database.');
const problems: string[] = [];
const expect = (ok: boolean, what: string) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) problems.push(what);
};
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

const database = await newDatabase(server);
const github = await fakeGitHub('Arrrzushi/autodeploy.ai');
const site = await startSite({ databaseUrl: database.url, github, fetchExploited: exploitedList });
try {
  for (const sample of SAMPLE_REPOS) {
    console.log(`\n${sample.name}`);
    await site.call('PUT', '/api/policy', DEFAULT_POLICY, site.owner);
    const job = new Promise<{ code: number | null; output: string }>((resolve) => {
      github.state.onDispatch = (d: Dispatch) => void runJob(github, d).then(resolve);
    });
    const { body: started } = await site.call<Run>('POST', '/api/runs', { sample: sample.id }, site.visitor('203.0.113.1'));
    const { code, output } = await job;
    let { body: run } = await site.call<Run>('GET', `/api/runs/${started.id}`);
    console.log(`  ${run.status}: ${GATES.map((g) => `${g} ${run.gates[g].status}`).join(', ')}`);
    const collected = run.evidence.vulnerabilities !== undefined && run.evidence.preview?.proof !== undefined;
    expect(code === 0 && collected, 'the job reported evidence for every gate');
    if (!collected) {
      console.log(output, run.logs.slice(-30).map((l) => `     [${l.gate}] ${l.text}`).join('\n'));
      continue;
    }
    expect(run.commit === sample.commit, 'it is the commit that was pinned');
    expect((run.evidence.inventory?.components.length ?? 0) > 0 && run.evidence.vulnerabilities!.targets > 0, `${run.evidence.inventory?.components.length} components, ${run.evidence.vulnerabilities!.findings.length} findings`);
    const proof = run.evidence.preview!.proof!;
    expect(proof.status < 500, `the preview answered ${proof.status}`);
    const picture = await fetch(`${site.base}/api/runs/${run.id}/screenshot`);
    expect(picture.status === 200 && proof.screenshot, `there is a picture of it (${(await picture.arrayBuffer()).byteLength} bytes)`);
    if (run.status === 'held') {
      await site.call('PUT', '/api/policy', { ...thresholdPolicy(null), exploited: 'follow' }, site.owner);
      run = (await site.call<Run>('POST', `/api/runs/${run.id}/recheck`, undefined, site.owner)).body;
    }
    expect(run.status === 'released', 'it is released when the policy allows it, without another build');
    const { body: signed } = await site.call<SignedRecord>('GET', `/api/runs/${run.id}/record`);
    expect((await verifyRecord(signed, site.signer.publicKey)).ok && readRecord(signed).reportedBy?.kind === 'github-actions', 'the record is signed and names the job');
  }
  expect(docker('ps', '--all', '--quiet', '--filter', 'label=autodeploy.run') === '', 'no container is left behind');
} finally {
  github.close();
  await site.close();
  await database.drop();
}
console.log(problems.length === 0 ? '\nEverything held up.' : `\n${problems.length} problems:\n- ${problems.join('\n- ')}`);
process.exitCode = problems.length === 0 ? 0 : 1;
