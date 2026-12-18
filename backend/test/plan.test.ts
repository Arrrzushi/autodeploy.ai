import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildProgress } from '../src/docker.ts';
import { explainDockerfile, makePlan, nodeMajor, portFromDockerfile } from '../src/plan.ts';

const repo = (files: Record<string, string>) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'autodeploy-test-'));
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content);
  return dir;
};
const open = { port: null, healthPath: null };

describe('plan', () => {
  it('uses the Dockerfile of the repository when there is one', async () => {
    const dir = repo({ Dockerfile: '# note\nFROM node:latest\nENV NODE_ENV=production PORT=4100\nCMD ["node","x"]\n', 'package.json': '{}' });
    const plan = await makePlan(dir, open, null);
    assert.equal(plan.write, null);
    assert.equal(plan.evidence.source, 'repository');
    assert.equal(plan.evidence.port, 4100);
    assert.match(plan.evidence.dockerfile[0]!.reason, /can change between builds/);
    assert.deepEqual(plan.evidence.facts.at(-1), { label: 'Runs as root', value: 'Yes' });
  });
  it('writes one for an Express app and finds its health path', async () => {
    const dir = repo({
      'package.json': JSON.stringify({ engines: { node: '>=22' }, scripts: { start: 'node server.js' }, dependencies: { express: '4.22.3' } }),
      'package-lock.json': '{}',
      'server.js': "app.get('/healthz', ok)",
    });
    const { evidence, write } = await makePlan(dir, open, null);
    assert.equal(evidence.stack, 'Express');
    assert.equal(evidence.healthPath, '/healthz');
    assert.match(write!, /^FROM node:22-alpine AS base/);
    assert.match(write!, /RUN npm ci --omit=dev/);
    assert.match(write!, /^USER node$/m);
    assert.match(write!, /CMD \["node","server\.js"\]/);
    assert.match(write!, /rm -rf \/usr\/local\/lib\/node_modules/);
  });
  it('keeps npm when the start script needs it', async () => {
    for (const scripts of [{ start: 'next start' }, { start: 'node a.js && id' }, { prestart: 'node setup.js', start: 'node a.js' }]) {
      const { write } = await makePlan(repo({ 'package.json': JSON.stringify({ scripts }) }), open, null);
      assert.match(write!, /CMD \["npm","start"\]/);
      assert.equal(/rm -rf \/usr/.test(write!), false);
    }
  });
  it('keeps an odd entry point inside quotes', async () => {
    const dir = repo({ 'package.json': JSON.stringify({ main: 'a.js"]\nRUN id' }) });
    const { write } = await makePlan(dir, open, null);
    assert.equal(/^RUN id/m.test(write!), false);
  });
  it('covers Python, Go and static sites', async () => {
    assert.match((await makePlan(repo({ 'requirements.txt': 'fastapi\nuvicorn\n', 'main.py': '' }), open, null)).write!, /"uvicorn","main:app"/);
    const go = (await makePlan(repo({ 'go.mod': 'module x' }), open, null)).write!;
    assert.match(go, /distroless/);
    assert.match(go, /COPY --from=build \/src \.\//);
    assert.match((await makePlan(repo({ 'package.json': '{"devDependencies":{"vite":"8"}}' }), open, null)).write!, /nginx-unprivileged/);
  });
  it('says what to do when nothing fits', async () => {
    await assert.rejects(makePlan(repo({ 'notes.txt': '' }), open, null), /Add a Dockerfile/);
  });
  it('reads versions, ports and base images', () => {
    assert.deepEqual([nodeMajor('>=26.1'), nodeMajor('12'), nodeMajor(undefined)], ['26', '24', '24']);
    assert.equal(portFromDockerfile('FROM x\nEXPOSE 8080/tcp'), 8080);
    assert.equal(portFromDockerfile('FROM x'), null);
    assert.match(explainDockerfile('FROM x@sha256:abc')[0]!.reason, /by digest/);
  });
});

describe('build progress', () => {
  it('follows BuildKit steps, never goes back and never claims to be done', () => {
    const measure = buildProgress();
    const seen = ['#1 [internal] load build definition', '#5 [deps 1/4] FROM node', '#6 [deps 2/4] WORKDIR', '#7 [stage-1 1/2] FROM node', '#8 [deps 4/4] RUN npm ci', '#9 [stage-1 2/2] COPY', 'done'].map(measure);
    assert.equal(seen[0], 0);
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i]! >= seen[i - 1]!);
    assert.ok(seen.at(-1)! > 0.5 && seen.at(-1)! < 1);
  });
});
