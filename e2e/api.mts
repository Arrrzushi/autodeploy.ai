/*
 * The real thing: a running server, real Docker, Syft and Trivy, and public
 * repositories from GitHub. Start the API first, then: npm run real-run
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { countBySeverity, decideFinding, DEFAULT_POLICY, thresholdPolicy } from '../shared/policy.ts';
import type { Run, SignedRecord } from '../shared/types.ts';

const API = process.env.API_URL ?? 'http://127.0.0.1:8206';
const DATA = process.env.DATA_DIR ?? path.join(import.meta.dirname, '..', 'backend', 'data');
const problems: string[] = [];
const rows: string[] = [];
const expect = (ok: boolean, what: string) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) problems.push(what);
};

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${url}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${url} answered ${response.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const moving = (run: Run) => run.status === 'queued' || run.status === 'running';

async function finish(id: string): Promise<Run> {
  for (;;) {
    const run = await call<Run>('GET', `/api/runs/${id}`);
    if (!moving(run)) return run;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const stoppedAt = (run: Run) => Object.entries(run.gates).find(([, g]) => g.status === 'held' || g.status === 'failed')?.[0] ?? 'none';

interface Case {
  name: string;
  request: Record<string, unknown>;
  /** "image" means it has to reach the vulnerability gate. What Trivy finds changes from week to week. */
  expect: 'image' | { status: Run['status']; gate: string };
}

const CASES: Case[] = [
  { name: 'Express, npm, no Dockerfile', request: { repoUrl: 'https://github.com/heroku/node-js-getting-started' }, expect: 'image' },
  { name: 'Express, yarn, no Dockerfile', request: { repoUrl: 'https://github.com/render-examples/express-hello-world' }, expect: 'image' },
  { name: 'FastAPI, no Dockerfile', request: { repoUrl: 'https://github.com/render-examples/fastapi' }, expect: 'image' },
  { name: 'Go with page files, no Dockerfile', request: { repoUrl: 'https://github.com/heroku/go-getting-started' }, expect: 'image' },
  { name: 'Its own Dockerfile', request: { repoUrl: 'https://github.com/docker/welcome-to-docker' }, expect: 'image' },
  { name: 'With a throwaway database', request: { repoUrl: 'https://github.com/heroku/node-js-getting-started', database: true }, expect: 'image' },
  { name: 'A health path that does not exist', request: { repoUrl: 'https://github.com/heroku/node-js-getting-started', healthPath: '/no-such-page' }, expect: { status: 'held', gate: 'smoke' } },
  { name: 'No app in it', request: { repoUrl: 'https://github.com/github/gitignore' }, expect: { status: 'failed', gate: 'plan' } },
  { name: 'A branch that does not exist', request: { repoUrl: 'https://github.com/heroku/node-js-getting-started', ref: 'no-such-branch' }, expect: { status: 'failed', gate: 'plan' } },
  { name: 'A repository that does not exist', request: { repoUrl: 'https://github.com/Arrrzushi/no-such-repository' }, expect: { status: 'failed', gate: 'plan' } },
];

async function checkReleased(run: Run) {
  const address = run.evidence.preview?.url;
  const answer = address ? await fetch(address).catch(() => null) : null;
  expect(Boolean(answer && answer.status < 500), `the preview answers at ${address} (${answer?.status ?? 'no answer'})`);
  const record = await call<SignedRecord>('GET', `/api/runs/${run.id}/record`);
  expect((await call<{ ok: boolean }>('POST', '/api/records/verify', record)).ok, 'the signature on the record is valid');
  const changed = JSON.parse(Buffer.from(record.payload, 'base64').toString()) as Record<string, unknown>;
  const forged = { ...record, payload: Buffer.from(JSON.stringify({ ...changed, commit: '0'.repeat(40) })).toString('base64') };
  expect(!(await call<{ ok: boolean }>('POST', '/api/records/verify', forged)).ok, 'a changed record is refused');
  expect(docker('image', 'inspect', '--format', '{{.Id}}', run.evidence.build!.imageRef) === run.evidence.build!.imageDigest, 'the digest is the one Docker has');
}

async function checkEvidence(run: Run) {
  const inventory = run.evidence.inventory!;
  const sbom = await call<{ packages: unknown[] }>('GET', `/api/runs/${run.id}/sbom`);
  expect(inventory.components.length > 0 && sbom.packages.length >= inventory.components.length, `Syft listed ${inventory.components.length} components (${inventory.tool})`);
  // Count again from the file Trivy wrote, without using the app's own reader.
  const raw = JSON.parse(await fs.readFile(path.join(DATA, 'evidence', run.id, 'trivy.json'), 'utf8')) as {
    Results?: { Vulnerabilities?: { VulnerabilityID: string; PkgName: string; InstalledVersion: string }[] }[];
  };
  const unique = new Set((raw.Results ?? []).flatMap((r) => (r.Vulnerabilities ?? []).map((v) => `${v.VulnerabilityID} ${v.PkgName} ${v.InstalledVersion}`)));
  const scan = run.evidence.vulnerabilities!;
  expect(scan.targets > 0 && unique.size === scan.findings.length, `Trivy found ${scan.findings.length} (${scan.tool}), and the app shows the same number`);
  expect(scan.exploitedListDate !== null, `the known exploited list was read (${scan.exploitedListDate})`);
}

/** A held run has to open with the right paperwork, and only with that. */
async function openHeldGate(run: Run): Promise<Run> {
  const findings = run.evidence.vulnerabilities!.findings;
  const blocked = findings.filter((f) => ['hold', 'needs-exception'].includes(decideFinding(f, DEFAULT_POLICY, [], new Date()).decision));
  expect(blocked.length > 0, `held for ${blocked.length} findings that the policy does not allow`);
  const refused = await call('POST', `/api/runs/${run.id}/exceptions`, { vulnerability: 'CVE-0000-0000', package: 'nothing', reason: 'x', approvedBy: 'x', expiresOn: '2000-01-01' }).then(() => false, () => true);
  expect(refused, 'an exception with false details is refused');
  const exceptable = blocked.every((f) => decideFinding(f, DEFAULT_POLICY, [], new Date()).decision === 'needs-exception');
  if (exceptable) {
    const day = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    for (const f of new Map(blocked.map((b) => [`${b.id} ${b.package}`, b])).values()) {
      await call('POST', `/api/runs/${run.id}/exceptions`, {
        vulnerability: f.id, package: f.package, reason: 'Accepted for this end to end check only.', approvedBy: 'End to end check', expiresOn: day,
      });
    }
    console.log('  opened with dated exceptions');
  } else {
    await call('PUT', '/api/policy', { ...thresholdPolicy(null), exploited: 'follow' });
    await call('POST', `/api/runs/${run.id}/recheck`);
    console.log('  opened by changing the policy, because a critical finding takes no exception');
  }
  const after = await finish(run.id);
  await call('PUT', '/api/policy', DEFAULT_POLICY);
  expect(after.status === 'released', `then it is released (${after.status} ${stoppedAt(after)} ${Object.values(after.gates).flatMap((g) => g.reasons).join(' ')})`);
  return after;
}

await call('PUT', '/api/policy', DEFAULT_POLICY);
const started = [];
for (const c of CASES) started.push({ c, id: (await call<Run>('POST', '/api/runs', { previewHours: 1, ...c.request })).id });

// Every run is judged by the default policy before any gate is opened by hand.
for (const { id } of started) await finish(id);

for (const { c, id } of started) {
  let run = await finish(id);
  const first = `${run.status}${run.status === 'released' ? '' : ` at ${stoppedAt(run)}`}`;
  console.log(`\n${c.name}: ${first}`);
  if (c.expect === 'image') {
    const reached = run.evidence.vulnerabilities !== undefined;
    expect(reached, `${c.name} reaches the vulnerability gate`);
    if (!reached) {
      console.log(Object.values(run.gates).flatMap((g) => g.reasons).map((r) => `     reason: ${r}`).join('\n'));
      console.log(run.evidence.plan?.dockerfile.map((l) => `     | ${l.code}`).join('\n'));
      console.log(run.logs.slice(-25).map((l) => `     [${l.gate}] ${l.text}`).join('\n'));
    } else {
      await checkEvidence(run);
      if (run.status === 'held') run = await openHeldGate(run);
      if (run.status === 'released') await checkReleased(run);
    }
  } else {
    expect(run.status === c.expect.status && stoppedAt(run) === c.expect.gate, `${c.name} is ${c.expect.status} at ${c.expect.gate}`);
    console.log(`     reason: ${Object.values(run.gates).flatMap((g) => g.reasons).join(' ')}`);
    expect(run.evidence.preview === undefined, 'and nothing was released');
  }
  const count = run.evidence.vulnerabilities ? countBySeverity(run.evidence.vulnerabilities.findings) : null;
  rows.push(`| ${c.name} | ${first} | ${run.evidence.inventory?.components.length ?? ''} | ${count ? `${count.critical} / ${count.high} / ${count.medium} / ${count.low}` : ''} |`);
}

console.log('\nCleaning up');
for (const { id } of started) {
  const run = await call<Run>('GET', `/api/runs/${id}`);
  if (run.status === 'released') await call('POST', `/api/runs/${id}/stop`);
}
expect(docker('ps', '--all', '--quiet', '--filter', 'label=autodeploy.run') === '', 'no container is left behind');
expect(docker('network', 'ls', '--quiet', '--filter', 'label=autodeploy.run') === '', 'no network is left behind');

if (process.env.GITHUB_STEP_SUMMARY) {
  await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, `| Repository | First result | Components | Critical / high / medium / low |\n| --- | --- | --- | --- |\n${rows.join('\n')}\n`);
}
console.log(problems.length === 0 ? '\nEverything held up.' : `\n${problems.length} problems:\n- ${problems.join('\n- ')}`);
process.exitCode = problems.length === 0 ? 0 : 1;
