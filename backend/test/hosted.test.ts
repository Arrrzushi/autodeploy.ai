import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { SAMPLE_REPOS, type Claim, type HostedStatus, type RunChanges } from '../../shared/hosted.ts';
import { DEFAULT_POLICY } from '../../shared/policy.ts';
import { readRecord, verifyRecord } from '../../shared/record.ts';
import { GATES, type Run, type SignedRecord } from '../../shared/types.ts';
import { readHostedConfig } from '../src/hosted/config.ts';
import { visitorId } from '../src/hosted/identity.ts';
import { readEvidence, readReport, readScreenshot } from '../src/hosted/report.ts';
import { FINISH_WITHIN, SILENT_FOR, START_WITHIN } from '../src/hosted/service.ts';
import { installFakeMachine } from './fake-tools.ts';
import { fakeGitHub, inDays, newDatabase, runJob, startSite, type FakeGitHub } from './hosted-site.ts';

const SERVER = process.env.TEST_DATABASE_URL;
const skip = SERVER ? false : 'Set TEST_DATABASE_URL to a PostgreSQL server on which these tests may create a database.';
const REPOSITORY = 'Arrrzushi/autodeploy.ai';

type Site = Awaited<ReturnType<typeof startSite>>;
const OPEN = { ...DEFAULT_POLICY, severities: { critical: 'record', high: 'record', medium: 'record', low: 'record', unknown: 'record' } } as const;

const PLAN = { stack: 'Express', source: 'template', facts: [{ label: 'Stack', value: 'Express' }], port: 3000, healthPath: '/health', dockerfile: [{ code: 'FROM node:24-alpine', reason: '' }] };
const SMOKE = {
  checks: [
    { name: 'GET /health', expected: '200 to 299', actual: '200', ok: true, ms: 3 },
    { name: 'GET /', expected: 'below 500', actual: '404', ok: true, ms: 2 },
    { name: 'Container stays up', expected: 'running', actual: 'running', ok: true, ms: null },
  ],
};
const EVIDENCE: Record<string, unknown> = {
  plan: PLAN,
  build: { imageDigest: `sha256:${'a'.repeat(64)}`, imageRef: 'somebody/else:latest', sizeBytes: 5 },
  smoke: SMOKE,
  inventory: { components: [{ name: 'lodash', version: '4.17.21', type: 'npm', licence: 'MIT', purl: null }], tool: 'Syft 1', hash: 'made up' },
  vulnerabilities: { findings: [], tool: 'Trivy 1', targets: 1, scannedAt: '1999-01-01', exploitedListDate: '1999-01-01' },
  preview: { url: 'https://evil.test', expiresAt: 'x', proof: { path: '/', status: 200, contentType: 'text/html', ms: 4, text: '<h1>Hi</h1>', screenshot: true, takenAt: 'x' } },
};

describe('hosted mode', { skip }, () => {
  let database: Awaited<ReturnType<typeof newDatabase>>;
  let github: FakeGitHub;
  let site: Site;
  let other: Site;
  let app: http.Server;
  const tools = installFakeMachine();

  before(async () => {
    database = await newDatabase(SERVER!);
    github = await fakeGitHub(REPOSITORY);
    const signingKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    site = await startSite({ databaseUrl: database.url, github, signingKey });
    // A second instance of the same site, with its own memory and connections.
    other = await startSite({ databaseUrl: database.url, github, signingKey });
    app = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>It is up</h1>'));
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    process.env.DOCKER_FAKE_PORT = String((app.address() as AddressInfo).port);
  });
  after(async () => {
    app?.close();
    await site?.close();
    await other?.close();
    github?.close();
    await database?.drop();
  });

  const setPolicy = (policy: unknown) => site.call('PUT', '/api/policy', policy, site.owner);
  const get = async (id: string) => (await site.call<Run>('GET', `/api/runs/${id}`)).body;
  const clear = async () => {
    github.state.onDispatch = null;
    site.clock.offset = other.clock.offset = 0;
    await site.db.record.deleteMany();
    await site.db.run.deleteMany();
  };
  /** Starts a run as the owner and claims it by hand, without a job program. */
  async function claimed(body: unknown = { repoUrl: 'https://github.com/owner/repo' }) {
    const started = await site.call<Run>('POST', '/api/runs', body, site.owner);
    assert.equal(started.status, 202);
    const dispatch = github.state.dispatches.at(-1)!;
    const identity = await github.identity({ run_id: String(dispatch.githubRunId) }, site.base);
    const claim = await site.call<Claim>('POST', `/api/runner/runs/${dispatch.runId}/claim`, undefined, { authorization: `Bearer ${identity}` });
    assert.equal(claim.status, 200);
    let seq = 0;
    const send = (report: object, token = claim.body.token) => site.call<{ seq: number; error?: string }>('POST', `/api/runner/runs/${dispatch.runId}/report`, report, { authorization: `Bearer ${token}` });
    const next = async (report: object) => {
      const result = await send({ seq: seq + 1, ...report });
      if (result.status === 200) seq += 1;
      return result;
    };
    const finish = (gate: string, extra: object = {}) =>
      next({ gate, state: 'finished', evidence: EVIDENCE[gate], ...(gate === 'plan' ? { commit: claim.body.request.ref, subject: 'A commit' } : {}), ...extra });
    return { id: dispatch.runId, dispatch, identity, claim: claim.body, send, next, finish, seq: () => seq };
  }

  describe('with the real job program', () => {
    it('collects everything, holds by the policy of the API, and releases after two exceptions', async () => {
      await clear();
      await setPolicy(DEFAULT_POLICY);
      const job = new Promise<{ code: number | null; output: string }>((resolve) => {
        github.state.onDispatch = (d) => void runJob(github, d).then(resolve);
      });
      const started = await site.call<Run>('POST', '/api/runs', { sample: 'express-yarn' }, site.visitor('203.0.113.1'));
      assert.equal(started.status, 202);
      const { code, output } = await job;
      assert.equal(code, 0, output);
      assert.match(output, /preview passed/);

      const held = await get(started.body.id);
      assert.equal(held.status, 'held');
      assert.deepEqual(GATES.map((g) => held.gates[g].status), ['passed', 'passed', 'passed', 'passed', 'held', 'waiting']);
      assert.equal(held.commit, SAMPLE_REPOS[0]!.commit);
      assert.equal(held.subject, 'Test commit');
      assert.equal(held.evidence.inventory!.components.length, 3);
      assert.ok(held.logs.some((l) => l.gate === 'build' && l.text.includes('npm ci')));
      assert.equal((await site.call('GET', `/api/runs/${held.id}/record`)).status, 404);

      const url = `/api/runs/${held.id}/exceptions`;
      const good = { vulnerability: 'CVE-2026-4800', package: 'lodash', reason: 'Templates are not used here.', approvedBy: 'Asha', expiresOn: inDays(10) };
      assert.equal((await site.call('POST', url, good)).status, 403);
      assert.equal((await site.call('POST', url, { ...good, reason: '' }, site.owner)).status, 400);
      assert.equal((await site.call<Run>('POST', url, good, site.owner)).body.status, 'held');
      const released = (await site.call<Run>('POST', url, { ...good, vulnerability: 'GHSA-0000-0000-0000', package: 'example' }, site.owner)).body;
      assert.equal(released.status, 'released');
      assert.equal(released.evidence.preview!.url, null);
      assert.equal(released.evidence.preview!.proof!.status, 200);
      assert.equal(released.evidence.preview!.proof!.text, '<h1>It is up</h1>');

      const signed = (await site.call<SignedRecord>('GET', `/api/runs/${held.id}/record`)).body;
      assert.deepEqual(await verifyRecord(signed, site.signer.publicKey), { ok: true });
      const record = readRecord(signed);
      assert.equal(record.exceptions.length, 2);
      assert.equal(record.reportedBy!.url, `https://github.com/${REPOSITORY}/actions/runs/${github.state.dispatches.at(-1)!.githubRunId}`);
      assert.equal(record.reportedBy!.workflowCommit, 'e'.repeat(40));
      assert.match(record.reportedBy!.statement, /did not build/);

      const picture = await fetch(`${site.base}/api/runs/${held.id}/screenshot`);
      assert.equal(picture.headers.get('content-type'), 'image/png');
      assert.equal(picture.headers.get('x-content-type-options'), 'nosniff');
      assert.ok((await picture.arrayBuffer()).byteLength > 60);
    });

    it('asks Docker for nothing after a failed build, and shows the last line', async () => {
      await clear();
      process.env.DOCKER_FAKE_BUILD = 'fail';
      const job = new Promise((resolve) => (github.state.onDispatch = (d) => void runJob(github, d).then(resolve)));
      const { body } = await site.call<Run>('POST', '/api/runs', { sample: 'go' }, site.visitor('203.0.113.1'));
      await job;
      delete process.env.DOCKER_FAKE_BUILD;
      const run = await get(body.id);
      assert.equal(run.status, 'failed');
      assert.match(run.gates.build.reasons[0]!, /npm ci did not complete/);
      assert.equal(run.gates.smoke.status, 'waiting');
    });

    it('is refused when the job built another commit than the one we named', async () => {
      await clear();
      process.env.DOCKER_FAKE_COMMIT = 'f'.repeat(40);
      const job = new Promise((resolve) => (github.state.onDispatch = (d) => void runJob(github, d).then(resolve)));
      const { body } = await site.call<Run>('POST', '/api/runs', { sample: 'go' }, site.visitor('203.0.113.1'));
      await job;
      delete process.env.DOCKER_FAKE_COMMIT;
      const run = await get(body.id);
      assert.equal(run.status, 'failed');
      assert.equal(run.commit, null);
      assert.match(run.gates.plan.reasons[0]!, /refused the evidence/);
    });

    it('stops when the owner stops the run', async () => {
      await clear();
      let dispatched: () => void = () => undefined;
      const ready = new Promise<void>((r) => (dispatched = r));
      process.env.DOCKER_FAKE_PREVIEW_PORT = '1';
      await setPolicy(OPEN);
      // The preview never answers, so the job is still waiting for it when it is stopped.
      const job = new Promise<{ code: number | null; output: string }>((resolve) => {
        github.state.onDispatch = (d) => {
          void runJob(github, d).then(resolve);
          dispatched();
        };
      });
      const { body } = await site.call<Run>('POST', '/api/runs', { sample: 'go' }, site.visitor('203.0.113.1'));
      await ready;
      while ((await get(body.id)).gates.preview.status !== 'running') await new Promise((r) => setTimeout(r, 100));
      assert.equal((await site.call('POST', `/api/runs/${body.id}/stop`)).status, 403);
      assert.equal((await site.call<Run>('POST', `/api/runs/${body.id}/stop`, undefined, site.owner)).body.status, 'stopped');
      const { code, output } = await job;
      delete process.env.DOCKER_FAKE_PREVIEW_PORT;
      assert.equal(code, 1);
      assert.match(output, /The API ended this run/);
      assert.ok(github.state.cancelled.includes(String(github.state.dispatches.at(-1)!.githubRunId)));
      assert.deepEqual(tools.calls().filter((c) => c.tool === 'docker').slice(-2).map((c) => c.args[0]), ['rm', 'network']);
      assert.equal((await get(body.id)).status, 'stopped');
    });
  });

  describe('identity of the job', () => {
    it('refuses every identity that is not exactly this job', async () => {
      await clear();
      await site.call('POST', '/api/runs', { sample: 'go' }, site.owner);
      const { runId, githubRunId } = github.state.dispatches.at(-1)!;
      const run_id = String(githubRunId);
      const claim = (token: string) => site.call('POST', `/api/runner/runs/${runId}/claim`, undefined, token ? { authorization: `Bearer ${token}` } : {});
      const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
      const none = Buffer.from('{"alg":"none"}').toString('base64url');
      const good = await github.identity({ run_id }, site.base);
      const bad: Record<string, string> = {
        'no token': '',
        'not a token': 'abc',
        'no signature': `${none}.${good.split('.')[1]}.`,
        'changed payload': `${good.split('.')[0]}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(good.split('.')[1]!, 'base64url').toString()), run_id: '1' })).toString('base64url')}.${good.split('.')[2]}`,
        'another key': await github.identity({ run_id }, site.base, { key: stranger }),
        'another audience': await github.identity({ run_id }, 'https://elsewhere.test'),
        'another issuer': await github.identity({ run_id }, site.base, { issuer: 'https://evil.test' }),
        expired: await github.identity({ run_id }, site.base, { issued: Math.floor(Date.now() / 1000) - 3600 }),
        'another repository': await github.identity({ run_id, repository: 'evil/autodeploy.ai' }, site.base),
        'another workflow': await github.identity({ run_id, workflow_ref: `${REPOSITORY}/.github/workflows/real-run.yml@refs/heads/main` }, site.base),
        'another branch': await github.identity({ run_id, ref: 'refs/heads/x', workflow_ref: `${REPOSITORY}/.github/workflows/hosted-run.yml@refs/heads/x` }, site.base),
        'a pull request': await github.identity({ run_id, event_name: 'pull_request' }, site.base),
        'another machine': await github.identity({ run_id, runner_environment: 'self-hosted' }, site.base),
        'a second attempt': await github.identity({ run_id, run_attempt: '2' }, site.base),
      };
      for (const [what, token] of Object.entries(bad)) assert.equal((await claim(token)).status, 401, what);
      assert.equal((await claim(await github.identity({ run_id: '1' }, site.base))).status, 403, 'another job of the same workflow');
      assert.equal((await claim(good)).status, 200);
      assert.equal((await claim(good)).status, 409, 'the same identity again');
      assert.equal((await site.call('POST', `/api/runner/runs/${'0'.repeat(12)}/claim`, undefined, { authorization: `Bearer ${good}` })).status, 404);
    });

    it('lets only one of many claims at the same moment through', async () => {
      await clear();
      await site.call('POST', '/api/runs', { sample: 'go' }, site.owner);
      const { runId, githubRunId } = github.state.dispatches.at(-1)!;
      const token = await github.identity({ run_id: String(githubRunId) }, site.base);
      const statuses = await Promise.all(Array.from({ length: 8 }, () => site.call('POST', `/api/runner/runs/${runId}/claim`, undefined, { authorization: `Bearer ${token}` }).then((r) => r.status)));
      assert.deepEqual(statuses.sort(), [200, 409, 409, 409, 409, 409, 409, 409]);
    });

    it('does not accept a claim for a job that GitHub never confirmed, or one that comes too late', async () => {
      await clear();
      await site.call('POST', '/api/runs', { sample: 'go' }, site.owner);
      const { runId, githubRunId } = github.state.dispatches.at(-1)!;
      const claim = async () => (await site.call('POST', `/api/runner/runs/${runId}/claim`, undefined, { authorization: `Bearer ${await github.identity({ run_id: String(githubRunId) }, site.base)}` })).status;
      await site.db.hostedJob.update({ where: { runId }, data: { githubRunId: null } });
      assert.equal(await claim(), 403);
      await site.db.hostedJob.update({ where: { runId }, data: { githubRunId } });
      site.clock.offset = START_WITHIN + 1000;
      assert.equal(await claim(), 409);
    });
  });

  describe('reports', () => {
    it('accepts a token for its own run only, and never after the run is over', async () => {
      await clear();
      await setPolicy(OPEN);
      const a = await claimed();
      const b = await claimed();
      const first = { seq: 1, gate: 'plan', state: 'running' };
      assert.equal((await b.send(first, a.claim.token)).status, 401);
      assert.equal((await b.send(first, '')).status, 401);
      assert.equal((await b.send(first, b.identity)).status, 401);
      assert.equal((await site.call('GET', '/api/runs', undefined, { authorization: `Bearer ${a.claim.token}` })).status, 401, 'not a token for anything else');
      assert.equal((await site.call('POST', `/api/runner/runs/${a.id}/report`, first, site.owner)).status, 401, 'nor does the owner report');
      for (const gate of ['plan', 'build', 'smoke', 'inventory', 'vulnerabilities', 'preview']) assert.equal((await a.finish(gate)).status, 200, gate);
      assert.equal((await get(a.id)).status, 'released');
      assert.equal((await a.send({ seq: a.seq(), gate: 'preview', state: 'running' })).status, 401);
      site.clock.offset = FINISH_WITHIN + 1000;
      assert.equal((await b.send(first)).status, 410);
    });

    it('takes a repeat for what it is and refuses gaps, jumps and another gate', async () => {
      await clear();
      const run = await claimed();
      assert.equal((await run.next({ gate: 'plan', state: 'running', logs: ['one'] })).status, 200);
      const repeat = await run.send({ seq: 1, gate: 'plan', state: 'running', logs: ['one', 'two'] });
      assert.deepEqual([repeat.status, repeat.body.seq], [200, 1]);
      assert.deepEqual((await get(run.id)).logs.map((l) => l.text), ['one']);
      assert.equal((await run.send({ seq: 3, gate: 'plan', state: 'running' })).status, 409);
      assert.equal((await run.send({ seq: 0, gate: 'plan', state: 'running' })).status, 409);
      assert.equal((await run.send({ seq: 2, gate: 'preview', state: 'finished', evidence: EVIDENCE.preview })).status, 409);
      // The same message from two connections at once still counts once.
      const twice = await Promise.all([1, 2].map(() => run.send({ seq: 2, gate: 'plan', state: 'running', logs: ['two'] })));
      assert.deepEqual(twice.map((r) => r.status), [200, 200]);
      assert.deepEqual((await get(run.id)).logs.map((l) => l.text), ['one', 'two']);
    });

    it('believes nothing it can work out itself', async () => {
      await clear();
      await setPolicy(DEFAULT_POLICY);
      const run = await claimed({ repoUrl: 'https://github.com/owner/repo', ref: 'main' });
      assert.equal(run.claim.request.ref, 'd'.repeat(40), 'a branch becomes one commit');
      await run.finish('plan', { subject: 'Nice\u0000 \u202eeman\ud800' });
      await run.finish('build');
      // It says ok, but the answer it reports is a 503.
      const lie = { checks: SMOKE.checks.map((c, i) => (i === 0 ? { ...c, actual: '503' } : c)) };
      await run.finish('smoke', { evidence: lie, last: true });
      const held = await get(run.id);
      assert.equal(held.status, 'held');
      assert.deepEqual(held.gates.smoke.reasons, ['GET /health: expected 200 to 299, got 503.']);
      assert.equal(held.subject, 'Nice eman');
      assert.equal(held.evidence.build!.imageRef, `autodeploy/${run.id}:run`);

      const second = await claimed();
      for (const gate of ['plan', 'build', 'smoke', 'inventory']) await second.finish(gate);
      const finding = { id: 'CVE-2026-1', package: 'lodash', installed: '1', fixed: '2', severity: 'critical', title: 'x', url: 'javascript:alert(1)', exploited: false };
      await second.finish('vulnerabilities', { evidence: { ...(EVIDENCE.vulnerabilities as object), findings: [finding] } });
      assert.equal((await get(second.id)).status, 'running', 'the rest of the evidence is still coming');
      await second.finish('preview');
      const after = await get(second.id);
      assert.equal(after.status, 'held');
      assert.equal(after.gates.preview.status, 'waiting');
      assert.equal(after.evidence.vulnerabilities!.findings[0]!.url, null);
      assert.equal(after.evidence.vulnerabilities!.exploitedListDate, '2026-12-17');
      assert.ok(Date.parse(after.evidence.vulnerabilities!.scannedAt) > Date.parse('2026-01-01'));
      assert.match(after.evidence.inventory!.hash, /^sha256:[0-9a-f]{64}$/);
      assert.equal(after.evidence.preview!.url, null);
      assert.equal(after.evidence.preview!.proof!.screenshot, false, 'no picture came with it');
    });

    it('does not release a run that stops early or leaves a gate out', async () => {
      await clear();
      await setPolicy(OPEN);
      const run = await claimed();
      await run.finish('plan');
      await run.finish('build', { last: true });
      const after = await get(run.id);
      assert.equal(after.status, 'failed');
      assert.equal((await site.call('GET', `/api/runs/${run.id}/record`)).status, 404);
      const second = await claimed();
      assert.equal((await second.next({ gate: 'plan', state: 'finished', evidence: PLAN })).status, 200);
      for (const gate of ['build', 'smoke', 'inventory', 'vulnerabilities', 'preview']) await second.finish(gate);
      assert.equal((await get(second.id)).status, 'held', 'it never said which commit it built');
    });

    it('refuses bodies and values that are too large', async () => {
      await clear();
      const run = await claimed();
      assert.equal((await run.send({ seq: 1, gate: 'plan', state: 'running', logs: ['x'.repeat(3.2 * 1024 * 1024)] })).status, 413);
      assert.equal((await run.send({ seq: 1, gate: 'plan', state: 'running', logs: Array(301).fill('x') })).status, 422);
      assert.equal((await site.call('POST', '/api/runs', { sample: 'x'.repeat(70_000) })).status, 413);
      const wrong = await site.call('POST', `/api/runner/runs/${run.id}/report`, 'x'.repeat(3.2 * 1024 * 1024), { authorization: 'Bearer wrong' });
      assert.equal(wrong.status, 401, 'the token is checked before the body is read');
      // The run is still fine, and its log stops growing at the limit.
      for (let i = 0; i < 15; i++) assert.equal((await run.next({ gate: 'plan', state: 'running', logs: Array(300).fill('y'.repeat(700)) })).status, 200);
      const { logs } = await get(run.id);
      assert.equal(logs.length, 4000);
      assert.equal(logs[0]!.text.length, 600);
    });

    it('sends the page only what changed', async () => {
      await clear();
      const run = await claimed();
      await run.next({ gate: 'plan', state: 'running', logs: ['one'] });
      const changes = async (version: number, after: number) => (await site.call<RunChanges>('GET', `/api/runs/${run.id}/changes?version=${version}&after=${after}`)).body;
      const first = await changes(-1, 0);
      assert.equal(first.run!.gates.plan.status, 'running');
      assert.equal(first.logs.length, 1);
      await run.next({ gate: 'plan', state: 'running', logs: ['two'], progress: 0.5 });
      const second = await changes(first.version, first.seq);
      assert.equal(second.run, null);
      assert.deepEqual(second.logs.map((l) => l.text), ['two']);
      assert.equal(second.progress, 0.5);
      assert.equal((await changes(second.version, second.seq)).logs.length, 0);
    });
  });

  describe('who may start what', () => {
    it('gives visitors the listed repositories and nothing else', async () => {
      await clear();
      const visitor = site.visitor('203.0.113.1');
      const before = github.state.dispatches.length;
      assert.equal((await site.call('POST', '/api/runs', { repoUrl: 'https://github.com/owner/repo' }, visitor)).status, 403);
      assert.equal((await site.call('POST', '/api/runs', { sample: 'other' }, visitor)).status, 400);
      assert.equal((await site.call('POST', '/api/runs', { sample: 'go' }, { authorization: 'Bearer guess' })).status, 401);
      assert.equal((await site.call('POST', '/api/runs', { sample: 'go' }, { origin: 'https://evil.test' })).status, 403);
      assert.equal((await site.call('PUT', '/api/policy', OPEN, visitor)).status, 403);
      assert.equal(github.state.dispatches.length, before);
      const { hosted } = (await site.call<{ hosted: HostedStatus }>('GET', '/api/status')).body;
      assert.equal(hosted.owner, false);
      assert.equal(hosted.samples.length, 5);
      assert.equal((await site.call<{ hosted: HostedStatus }>('GET', '/api/status', undefined, site.owner)).body.hosted.owner, true);
    });

    it('refuses private, huge, missing and non-GitHub repositories for the owner too', async () => {
      await clear();
      github.state.repos.set('owner/secret', { private: true, visibility: 'private', size: 1 });
      github.state.repos.set('owner/huge', { private: false, visibility: 'public', size: 900 * 1024 });
      const start = (repoUrl: string, ref = '') => site.call<{ fields: Record<string, string> }>('POST', '/api/runs', { repoUrl, ref }, site.owner);
      const before = github.state.dispatches.length;
      for (const url of ['https://github.com/owner/secret', 'https://github.com/owner/huge', 'https://github.com/owner/none', 'https://gitlab.com/owner/repo', 'https://github.com@evil.test/a/b', 'https://github.com/a/b;id', 'file:///etc/passwd']) {
        const { status, body } = await start(url);
        assert.equal(status, 400, url);
        assert.ok(body.fields.repoUrl, url);
      }
      assert.ok((await start('https://github.com/owner/repo', 'missing')).body.fields.ref);
      assert.ok((await start('https://github.com/owner/repo', '$(id)')).body.fields.ref);
      assert.equal(github.state.dispatches.length, before);
    });

    it('shows the recent run instead of building the same sample again', async () => {
      await clear();
      const first = await site.call<Run>('POST', '/api/runs', { sample: 'go' }, site.visitor('203.0.113.1'));
      const second = await other.call<Run>('POST', '/api/runs', { sample: 'go' }, site.visitor('203.0.113.2'));
      assert.deepEqual([first.status, second.status], [202, 200]);
      assert.equal(second.body.id, first.body.id);
      assert.equal((await site.call<{ hosted: HostedStatus }>('GET', '/api/status')).body.hosted.samples.find((s) => s.id === 'go')!.recent!.id, first.body.id);
      // A run that failed is not a result to show. Another may start.
      await site.call('POST', `/api/runs/${first.body.id}/stop`, undefined, site.owner);
      assert.equal((await site.call('POST', '/api/runs', { sample: 'go' }, site.visitor('203.0.113.2'))).status, 202);
    });

    it('keeps its limits when many requests reach different instances at once', async () => {
      await clear();
      for (const s of [site, other]) Object.assign(s.config.limits, { active: 3, perDay: 5, perVisitor: 2 });
      const ids = SAMPLE_REPOS.map((s) => s.id);
      const start = (s: Site, sample: string, address: string) => s.call<{ error?: string }>('POST', '/api/runs', { sample }, s.visitor(address));
      // The same visitor, both instances, all samples at once.
      const mine = await Promise.all(ids.flatMap((id, i) => [start(i % 2 ? site : other, id, '203.0.113.9')]));
      assert.deepEqual(mine.map((r) => r.status).sort(), [202, 202, 429, 429, 429]);
      // Others, until the number of moving runs is reached.
      const rest = await Promise.all(ids.map((id, i) => start(i % 2 ? site : other, id, `203.0.113.${20 + i}`)));
      assert.equal(rest.filter((r) => r.status === 202).length, 1);
      assert.equal(rest.filter((r) => r.status === 200).length, 2);
      assert.equal(await site.db.hostedJob.count({ where: { endedAt: null } }), 3);
      // End them. The daily total still counts them.
      for (const { runId } of await site.db.hostedJob.findMany()) await site.call('POST', `/api/runs/${runId}/stop`, undefined, site.owner);
      const later = [];
      for (const [i, id] of ids.entries()) later.push((await start(site, id, `203.0.113.${40 + i}`)).status);
      assert.deepEqual(later, [202, 202, 429, 429, 429]);
      assert.equal((await site.call<{ hosted: HostedStatus }>('GET', '/api/status')).body.hosted.left, 0);
      site.clock.offset = 25 * 3_600_000;
      assert.equal((await start(site, 'go', '203.0.113.9')).status, 202, 'a day later there is room again');
      for (const s of [site, other]) Object.assign(s.config.limits, { active: 10, perDay: 50, perVisitor: 50 });
    });

    it('stores no address, and counts an IPv6 home as one visitor', async () => {
      const key = site.config.visitorKey;
      assert.equal(visitorId('2001:db8:1:2::1', key), visitorId('2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd', key));
      assert.notEqual(visitorId('2001:db8:1:2::1', key), visitorId('2001:db8:1:3::1', key));
      assert.equal(visitorId('::ffff:203.0.113.1', key), visitorId('203.0.113.1', key));
      assert.notEqual(visitorId('203.0.113.1', key), visitorId('203.0.113.1', 'another key'));
      const stored = JSON.stringify(await site.db.hostedJob.findMany({ select: { visitor: true } }));
      assert.equal(stored.includes('203.0.113'), false);
    });
  });

  describe('runs that get stuck', () => {
    it('says so when GitHub does not start the job', async () => {
      await clear();
      github.state.broken = true;
      const { status, body } = await site.call<{ error: string }>('POST', '/api/runs', { sample: 'go' }, site.visitor('203.0.113.1'));
      github.state.broken = false;
      assert.equal(status, 502);
      assert.equal(JSON.stringify(body).includes('dispatch-token'), false);
      const [run] = (await site.call<Run[]>('GET', '/api/runs')).body;
      assert.equal(run!.status, 'failed');
    });

    it('closes runs without a machine, gone silent or over time, and cancels their jobs', async () => {
      await clear();
      await setPolicy(OPEN);
      await site.call('POST', '/api/runs', { sample: 'go' }, site.owner);
      const waiting = github.state.dispatches.at(-1)!;
      const silent = await claimed();
      const busy = await claimed();
      await silent.finish('plan');
      site.clock.offset = SILENT_FOR - 5000;
      assert.equal((await busy.finish('plan')).status, 200);
      site.clock.offset = SILENT_FOR + 5000;
      const gone = await get(silent.id);
      assert.equal(gone.status, 'failed');
      assert.match(gone.gates.build.reasons[0]!, /stopped reporting/);
      assert.equal((await silent.finish('build')).status, 401);
      assert.equal((await get(busy.id)).status, 'running');

      site.clock.offset = START_WITHIN + 1000;
      await site.call('GET', '/api/runs');
      assert.match((await get(waiting.runId)).gates.plan.reasons[0]!, /a machine in time/);

      site.clock.offset = 0;
      const slow = await claimed();
      for (site.clock.offset = 0; site.clock.offset < FINISH_WITHIN; site.clock.offset += SILENT_FOR / 2) assert.equal((await slow.next({ gate: 'plan', state: 'running' })).status, 200);
      site.clock.offset = FINISH_WITHIN + 1000;
      assert.match((await get(slow.id)).gates.plan.reasons[0]!, /longer than this site allows/);
      for (const id of [waiting.githubRunId, silent.dispatch.githubRunId, slow.dispatch.githubRunId]) assert.ok(github.state.cancelled.includes(String(id)));
    });
  });

  describe('list and search', () => {
    it('finds a component in every run without sending every inventory', async () => {
      await clear();
      await setPolicy(OPEN);
      const run = await claimed();
      const components = [{ name: 'lodash', version: '4.17.21', type: 'npm', licence: 'MIT', purl: null }, { name: 'lodash.merge', version: '4.6.2', type: 'npm', licence: null, purl: null }, { name: 'express', version: '4.1.0', type: 'npm', licence: 'MIT', purl: null }];
      const finding = { id: 'CVE-2026-7', package: 'express', installed: '4.1.0', fixed: null, severity: 'low', title: 'x', url: null };
      for (const gate of ['plan', 'build', 'smoke']) await run.finish(gate);
      await run.finish('inventory', { evidence: { components, tool: 'Syft 1' } });
      await run.finish('vulnerabilities', { evidence: { findings: [finding], tool: 'Trivy 1', targets: 1 } });
      await run.finish('preview');
      const found = async (q: string) => (await site.call<Run[]>('GET', `/api/runs?q=${encodeURIComponent(q)}`)).body.map((r) => r.evidence.inventory?.components.map((c) => c.name));
      assert.deepEqual(await found('lodash'), [['lodash', 'lodash.merge']]);
      assert.deepEqual(await found('LODASH@4.17'), [['lodash']]);
      assert.deepEqual(await found('cve-2026-7'), [['express']]);
      assert.deepEqual(await found('owner/repo'), [[]]);
      assert.deepEqual(await found('%'), []);
      assert.deepEqual(await found("' OR 1=1 --"), []);
      assert.deepEqual((await site.call<Run[]>('GET', '/api/runs')).body[0]!.evidence, {});
      const [trial] = (await site.call<Run[]>('GET', '/api/runs/for-policy')).body;
      assert.equal(trial!.evidence.inventory!.components.length, 3);
      assert.equal(trial!.evidence.vulnerabilities!.findings.length, 1);
    });
  });
});

describe('reading a report', () => {
  const context = { runId: 'abcdefabcdef', asked: { port: null, healthPath: null }, healthPath: '/health', exploited: null, hasScreenshot: false, now: new Date() };
  it('refuses shapes it does not know', async () => {
    for (const body of [null, [], 'x', {}, { seq: -1, gate: 'plan', state: 'running' }, { seq: 1.5, gate: 'plan', state: 'running' }, { seq: 1, gate: '__proto__', state: 'running' }, { seq: 1, gate: 'plan', state: 'passed' }, { seq: 1, gate: 'plan', state: 'running', progress: 2 }, { seq: 1, gate: 'plan', state: 'running', logs: [{}] }]) {
      assert.throws(() => readReport(body), /refused/, JSON.stringify(body));
    }
    const bad: [string, unknown][] = [
      ['plan', { ...PLAN, healthPath: '//evil' }],
      ['plan', { ...PLAN, port: 70_000 }],
      ['plan', { ...PLAN, source: 'model' }],
      ['build', { imageDigest: 'sha256:short', sizeBytes: 1 }],
      ['smoke', { checks: [] }],
      ['smoke', { checks: SMOKE.checks.slice(1) }],
      ['inventory', { components: Array(6001).fill({ name: 'a', version: '1', type: 'npm' }), tool: 'x' }],
      ['inventory', { components: [{ name: '', version: '1', type: 'npm' }], tool: 'x' }],
      ['vulnerabilities', { findings: [{ id: 'x', package: 'y', installed: '1', severity: 'fine', title: '' }], tool: 'x', targets: 1 }],
      ['vulnerabilities', { findings: [], tool: 'x' }],
      ['preview', { url: 'https://evil.test' }],
    ];
    for (const [gate, evidence] of bad) await assert.rejects(readEvidence(gate as 'plan', evidence, context), /refused/, gate);
    await assert.rejects(readEvidence('plan', PLAN, { ...context, asked: { port: 8080, healthPath: null } }), /not the one that was asked for/);
  });
  it('takes only a small PNG as a picture', () => {
    const png = readFileSync(path.join(import.meta.dirname, 'fixtures', 'page.png'));
    assert.ok(readScreenshot(png.toString('base64')));
    assert.equal(readScreenshot(undefined), null);
    const wide = Buffer.from(png);
    wide.writeUInt32BE(50_000, 16);
    for (const bytes of [wide, Buffer.from(`<svg onload="alert(1)">${' '.repeat(80)}`), png.subarray(0, -4), Buffer.alloc(0)]) assert.throws(() => readScreenshot(bytes.toString('base64')), /refused/);
    assert.throws(() => readScreenshot('A'.repeat(1_000_000)), /refused/);
  });
});

describe('hosted settings', () => {
  it('names what is missing and shows no value', () => {
    assert.throws(() => readHostedConfig({ AUTODEPLOY_TOKEN: 'secret-value' }), (e: Error) => /DATABASE_URL, AUTODEPLOY_SIGNING_KEY, HOSTED_GITHUB_TOKEN, HOSTED_URL/.test(e.message) && !e.message.includes('secret-value'));
    const all = { DATABASE_URL: 'x', AUTODEPLOY_TOKEN: 'x'.repeat(24), AUTODEPLOY_SIGNING_KEY: 'x', HOSTED_GITHUB_TOKEN: 'x' };
    assert.equal(readHostedConfig({ ...all, VERCEL_PROJECT_PRODUCTION_URL: 'a.vercel.app' }).publicUrl, 'https://a.vercel.app');
    assert.throws(() => readHostedConfig({ ...all, HOSTED_URL: 'http://a.test' }), /https/);
    assert.throws(() => readHostedConfig({ ...all, HOSTED_URL: 'https://a.test', HOSTED_PER_DAY: '-1' }), /HOSTED_PER_DAY/);
  });
});
