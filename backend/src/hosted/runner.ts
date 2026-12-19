import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Claim } from '../../../shared/hosted.ts';
import { thresholdPolicy } from '../../../shared/policy.ts';
import type { Policy, Run } from '../../../shared/types.ts';
import { checkRunRequest } from '../../../shared/validate.ts';
import { checkTools } from '../exec.ts';
import { Pipeline } from '../pipeline.ts';
import { RUN_ID } from '../store.ts';
import { lookAt } from './proof.ts';
import { Reporter, RunOver } from './reporter.ts';

/*
 * Runs inside the GitHub Actions job. It uses the same pipeline as a server of
 * your own, reports what it finds, and decides nothing: no policy, no signing
 * key and no database are here. It imports nothing from node_modules either, so
 * the job installs no packages.
 *
 * Nothing a repository wrote is printed. GitHub reads "::" commands from the
 * output of a job, and a build log could contain one.
 */

/** A little under the limit of the workflow, so the run can still say why it ended. */
const TIME_LIMIT = 20 * 60_000;
const BEAT = 4000;

/** Lets everything through, so evidence is collected for every gate. The API has the real policy. */
const COLLECT: Policy = { ...thresholdPolicy(null), exploited: 'follow', deniedLicences: [] };

function setting(name: string, pattern: RegExp): string {
  const value = process.env[name] ?? '';
  if (!pattern.test(value)) throw new Error(`${name} is missing or not valid.`);
  return value;
}

/** Asks GitHub to vouch for this job, for this one API only. */
async function identity(audience: string): Promise<string> {
  const url = new URL(setting('ACTIONS_ID_TOKEN_REQUEST_URL', /^https?:\/\//));
  const secret = setting('ACTIONS_ID_TOKEN_REQUEST_TOKEN', /./);
  url.searchParams.set('audience', audience);
  const response = await fetch(url, { headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`GitHub did not vouch for this job (${response.status}).`);
  return ((await response.json()) as { value: string }).value;
}

async function claim(api: string, runId: string): Promise<Claim> {
  const response = await fetch(`${api}/api/runner/runs/${runId}/claim`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await identity(api)}` },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`The API did not hand over the run (${response.status}).`);
  return (await response.json()) as Claim;
}

const runId = setting('AUTODEPLOY_RUN_ID', RUN_ID);
const api = setting('AUTODEPLOY_API_URL', /^(https:\/\/[A-Za-z0-9.-]+|http:\/\/127\.0\.0\.1:\d+)$/);
const { token, request } = await claim(api, runId);
// Claimed, and nobody can claim it twice. From here on the job needs no identity.
delete process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
delete process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
console.log(`Claimed run ${runId}.`);

const checked = checkRunRequest(request);
const reporter = new Reporter(`${api}/api/runner/runs/${runId}/report`, token);
if (!checked.ok) {
  await reporter.giveUp('The request could not be read.');
  process.exit(1);
}

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'autodeploy-data-'));
let live: Run | null = null;
let seen = '';
const tell = () => {
  if (!live) return;
  const now = Object.entries(live.gates).map(([gate, g]) => `${gate} ${g.status}`).join(', ');
  if (now !== seen) console.log(now);
  seen = now;
};
const follow = async (run: Run): Promise<void> => {
  live = run;
  tell();
  await reporter.update(run).catch(stopOn);
};
const pipeline = new Pipeline({
  store: {
    saveRun: follow,
    getRun: async () => live,
    listRuns: async () => (live ? [live] : []),
    getPolicy: async () => COLLECT,
    saveRecord: async () => {
      throw new Error('This machine does not sign.');
    },
  },
  signer: null,
  config: { dataDir, previewHost: '127.0.0.1', model: null },
  prove: async (address) => {
    const { proof, screenshot } = await lookAt(address);
    reporter.screenshot = screenshot;
    return proof;
  },
});
function stopOn(error: unknown): void {
  console.error(error instanceof RunOver || error instanceof Error ? error.message : 'A report failed.');
  process.exitCode = 1;
  // Not awaited: this can be called from inside the pipeline.
  void pipeline.stop(runId).catch(() => undefined);
}

const missing = Object.entries(await checkTools()).filter(([, version]) => version === null).map(([tool]) => tool);
if (missing.length > 0) console.error(`Not available: ${missing.join(', ')}.`);

await pipeline.start(checked.value, runId);
const beat = setInterval(() => {
  if (live) void reporter.beat(live).catch(stopOn);
}, BEAT);
const limit = setTimeout(() => {
  void reporter.giveUp(`The run took longer than ${TIME_LIMIT / 60_000} minutes and was stopped.`).catch(() => undefined).then(() => pipeline.stop(runId).catch(() => undefined));
}, TIME_LIMIT);
await pipeline.idle();
clearInterval(beat);
clearTimeout(limit);
await reporter.giveUp('The job ended without finishing this gate.').catch(stopOn);
await fs.rm(dataDir, { recursive: true, force: true });
console.log('Done.');
