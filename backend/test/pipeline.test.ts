import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DEFAULT_POLICY } from '../../shared/policy.ts';
import { readRecord, verifyRecord } from '../../shared/record.ts';
import type { Run, SignedRecord } from '../../shared/types.ts';
import { createApp } from '../src/app.ts';
import { readConfig, type Config } from '../src/config.ts';
import { Pipeline } from '../src/pipeline.ts';
import { createSigner, newSigningKey, type Signer } from '../src/signing.ts';
import { fileStore, type Store } from '../src/store.ts';
import { installFakeTools } from './fake-tools.ts';

const tools = installFakeTools();
const TOKEN = 'a-long-enough-test-token';
let health = 200;
let target: http.Server;
let api: http.Server;
let base: string;
let store: Store;
let signer: Signer;
let pipeline: Pipeline;

const listen = (server: http.Server) =>
  new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));

async function call<T = Run>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}
async function deploy(extra: Record<string, unknown> = {}): Promise<Run> {
  const { status, body } = await call('POST', '/api/runs', { repoUrl: 'https://github.com/owner/repo', ref: 'main', ...extra });
  assert.equal(status, 202);
  await pipeline.idle();
  return (await call('GET', `/api/runs/${body.id}`)).body;
}
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

before(async () => {
  target = http.createServer((req, res) => res.writeHead(req.url === '/health' ? health : 200).end());
  process.env.DOCKER_FAKE_PORT = new URL(await listen(target)).port;
  const config: Config = { ...readConfig({ AUTODEPLOY_TOKEN: TOKEN }), dataDir: path.join(tools.dir, 'data') };
  store = await fileStore(config.dataDir);
  signer = await createSigner(newSigningKey());
  pipeline = new Pipeline({
    store,
    signer,
    config,
    smokeTimeoutMs: 2000,
    fetchExploited: async () => ({ ids: new Set(), date: '2026-12-17' }),
    fetchRepo: async (_url, _ref, dir) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'package.json'), '{"dependencies":{"express":"4"}}');
      writeFileSync(path.join(dir, 'server.js'), "app.get('/health')");
      return { dir, commit: 'd'.repeat(40), subject: 'Test commit' };
    },
  });
  api = http.createServer(createApp({ config, store, signer, pipeline }));
  base = await listen(api);
});
after(() => {
  target.close();
  api.close();
});

describe('pipeline with stand-in tools', () => {
  let held: Run;

  it('holds at the vulnerability gate and keeps the evidence so far', async () => {
    held = await deploy({ database: true });
    assert.equal(held.status, 'held');
    assert.deepEqual(Object.values(held.gates).map((g) => g.status), ['passed', 'passed', 'passed', 'passed', 'held', 'waiting']);
    assert.match(held.gates.vulnerabilities.reasons[0]!, /CVE-2026-4800 in lodash 4\.17\.21 is high\. Fixed in 4\.18\.0\./);
    assert.equal(held.evidence.inventory!.components.length, 3);
    assert.equal(held.evidence.inventory!.tool, 'Syft 1.38.0');
    assert.equal((await call('GET', `/api/runs/${held.id}/record`)).status, 404);
  });

  it('refuses an exception without a reason, then releases with two good ones', async () => {
    const url = `/api/runs/${held.id}/exceptions`;
    const good = { vulnerability: 'CVE-2026-4800', package: 'lodash', reason: 'Templates are not used here.', approvedBy: 'Asha', expiresOn: inDays(10) };
    const bad = await call<{ fields: Record<string, string> }>('POST', url, { ...good, reason: '' });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.fields.reason);

    const first = await call('POST', url, good);
    assert.equal(first.body.status, 'held');
    assert.equal(first.body.gates.vulnerabilities.reasons.length, 1);
    await call('POST', url, { ...good, vulnerability: 'GHSA-0000-0000-0000', package: 'example' });
    await pipeline.idle();

    const run = (await call('GET', `/api/runs/${held.id}`)).body;
    assert.equal(run.status, 'released');
    assert.match(run.evidence.preview!.url!, /^http:\/\/127\.0\.0\.1:\d+$/);

    const signed = (await call<SignedRecord>('GET', `/api/runs/${held.id}/record`)).body;
    assert.deepEqual(await verifyRecord(signed, signer.publicKey), { ok: true });
    const record = readRecord(signed);
    assert.equal(record.commit, 'd'.repeat(40));
    assert.equal(record.exceptions.length, 2);
    assert.deepEqual(record.findings.map((f) => f.decision).sort(), ['exception', 'exception', 'recorded']);
    assert.deepEqual((await call('POST', '/api/records/verify', signed)).body, { ok: true });
  });

  it('takes the preview down when its time is up', async () => {
    assert.equal(await pipeline.reap(new Date()), 0);
    assert.equal(await pipeline.reap(new Date(Date.now() + 100 * 3_600_000)), 1);
    const run = (await call('GET', `/api/runs/${held.id}`)).body;
    assert.ok(run.evidence.preview!.stoppedAt);
    assert.equal((await call('POST', `/api/runs/${held.id}/stop`)).status, 409);
  });

  it('holds at the smoke gate and cleans up', async () => {
    health = 503;
    const run = await deploy();
    health = 200;
    assert.equal(run.status, 'held');
    assert.deepEqual(run.gates.smoke.reasons, ['GET /health: expected 200 to 299, got 503.']);
    const last = tools.calls().filter((c) => c.tool === 'docker').slice(-2);
    assert.deepEqual(last.map((c) => c.args[0]), ['rm', 'network']);
    assert.equal((await call('POST', `/api/runs/${run.id}/recheck`)).status, 409);
  });

  it('says so when the app stops at once, and shows its last lines', async () => {
    process.env.DOCKER_FAKE_CRASH = '1';
    const run = await deploy();
    delete process.env.DOCKER_FAKE_CRASH;
    assert.equal(run.status, 'failed');
    assert.match(run.gates.smoke.reasons[0]!, /stopped right after it started, with exit code 2/);
    assert.ok(run.logs.some((l) => l.gate === 'smoke' && l.text === 'panic: no such file'));
  });

  it('keeps the policy a run was released under', async () => {
    const open = { ...DEFAULT_POLICY, severities: { critical: 'record', high: 'record', medium: 'record', low: 'record', unknown: 'record' } } as const;
    await call('PUT', '/api/policy', open);
    const run = await deploy();
    await call('PUT', '/api/policy', DEFAULT_POLICY);
    assert.equal(run.status, 'released');
    assert.deepEqual((await call('GET', `/api/runs/${run.id}`)).body.policy, open);
  });

  it('does not call a preview ready until it answers', async () => {
    await call('PUT', '/api/policy', { ...DEFAULT_POLICY, severities: { critical: 'record', high: 'record', medium: 'record', low: 'record', unknown: 'record' } });
    process.env.DOCKER_FAKE_PREVIEW_PORT = '1';
    const run = await deploy();
    delete process.env.DOCKER_FAKE_PREVIEW_PORT;
    await call('PUT', '/api/policy', DEFAULT_POLICY);
    assert.equal(run.status, 'failed');
    assert.deepEqual(run.gates.preview.reasons, ['The preview started but never answered.']);
    assert.equal(run.evidence.preview, undefined);
    assert.equal((await call('GET', `/api/runs/${run.id}/record`)).status, 404);
  });

  it('fails at the build gate with the last line Docker wrote', async () => {
    process.env.DOCKER_FAKE_BUILD = 'fail';
    const run = await deploy();
    delete process.env.DOCKER_FAKE_BUILD;
    assert.equal(run.status, 'failed');
    assert.match(run.gates.build.reasons[0]!, /npm ci did not complete/);
  });

  it('does not read a broken scan as a clean one', async () => {
    const real = process.env.TRIVY_FAKE_RESULT;
    process.env.TRIVY_FAKE_RESULT = tools.write('broken.json', '{"SchemaVersion":2,');
    const run = await deploy();
    assert.equal(run.status, 'failed');
    assert.match(run.gates.vulnerabilities.reasons[0]!, /valid JSON/);
    process.env.TRIVY_FAKE_RESULT = tools.write('empty.json', '{"SchemaVersion":2}');
    assert.equal((await deploy()).status, 'held');
    process.env.TRIVY_FAKE_RESULT = real;
  });

  it('lets a held run through after the policy changes, without a new build', async () => {
    const run = await deploy();
    const builds = () => tools.calls().filter((c) => c.args[0] === 'build').length;
    const before = builds();
    const loose = { ...DEFAULT_POLICY, severities: { ...DEFAULT_POLICY.severities, high: 'record', unknown: 'record' } };
    assert.equal((await call('PUT', '/api/policy', loose)).status, 200);
    await call('POST', `/api/runs/${run.id}/recheck`);
    await pipeline.idle();
    assert.equal((await call('GET', `/api/runs/${run.id}`)).body.status, 'released');
    assert.equal(builds(), before);
    await call('PUT', '/api/policy', DEFAULT_POLICY);
  });

  it('gives Docker the image name and limits as separate arguments', () => {
    const call = tools.calls().find((c) => c.args[0] === 'run' && c.args.includes('no-new-privileges'))!;
    assert.ok(call.args.includes('--memory'));
    assert.match(call.args.at(-1)!, /^autodeploy\/[a-z0-9]{12}:run$/);
    const database = tools.calls().find((c) => c.args.includes('postgres:17-alpine'))!;
    assert.ok(database.args.includes('POSTGRES_PASSWORD'));
    assert.equal(database.args.some((a) => a.startsWith('POSTGRES_PASSWORD=')), false);
    assert.equal(database.args.includes('--publish'), false);
  });
});

describe('API', () => {
  it('refuses bad input before anything starts', async () => {
    const before = tools.calls().length;
    const bad = await call<{ fields: Record<string, string> }>('POST', '/api/runs', { repoUrl: 'https://github.com/a/b;id', ref: '--upload-pack=id' });
    assert.equal(bad.status, 400);
    assert.deepEqual(Object.keys(bad.body.fields), ['repoUrl', 'ref']);
    assert.equal(tools.calls().length, before);
    assert.equal((await call('GET', '/api/runs/..%2F..%2Fpolicy')).status, 404);
    assert.equal((await call('PUT', '/api/policy', {})).status, 400);
  });
  it('asks for the token and turns away other sites', async () => {
    assert.equal((await call('GET', '/api/runs', undefined, { Authorization: 'Bearer nope' })).status, 401);
    assert.equal((await call('GET', '/api/status', undefined, { Authorization: '' })).status, 200);
    assert.equal((await call('POST', '/api/runs', {}, { Origin: 'https://evil.test' })).status, 403);
  });
  it('will not listen to the network without a token', () => {
    assert.throws(() => readConfig({ HOST: '0.0.0.0' }), /AUTODEPLOY_TOKEN/);
    assert.throws(() => readConfig({ AUTODEPLOY_TOKEN: 'short' }), /24 characters/);
  });
  it('marks runs cut off by a restart as failed', async () => {
    const run = await deploy();
    await store.saveRun({ ...run, status: 'running', gates: { ...run.gates, vulnerabilities: { status: 'running', progress: 0.4, reasons: [] } } });
    await pipeline.recover();
    const after = (await store.getRun(run.id))!;
    assert.equal(after.status, 'failed');
    assert.match(after.gates.vulnerabilities.reasons[0]!, /restarted/);
  });
});
