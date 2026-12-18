import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { run, toolEnv } from '../src/exec.ts';
import { checkout, readInside } from '../src/repo.ts';

const temp = () => mkdtempSync(path.join(os.tmpdir(), 'autodeploy-test-'));

describe('running tools', () => {
  it('passes shell text as one plain argument', async () => {
    const marker = path.join(temp(), 'owned');
    for (const bad of [`x; touch ${marker}`, `$(touch ${marker})`, `\`touch ${marker}\``, `x && touch ${marker}`, `x | touch ${marker}`]) {
      const result = await run('git', ['rev-parse', '--verify', '--end-of-options', bad]);
      assert.notEqual(result.code, 0);
    }
    assert.equal(existsSync(marker), false);
  });
  it('keeps server secrets out of the tools', () => {
    process.env.AUTODEPLOY_SIGNING_KEY = 'secret';
    process.env.DATABASE_URL = 'secret';
    const env = toolEnv();
    delete process.env.AUTODEPLOY_SIGNING_KEY;
    delete process.env.DATABASE_URL;
    assert.equal(JSON.stringify(env).includes('secret'), false);
    assert.ok(env.PATH);
  });
  it('stops a tool that runs too long and one that is cancelled', async () => {
    const bin = temp();
    writeFileSync(path.join(bin, 'syft'), '#!/bin/sh\nsleep 5\n', { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = `${bin}:${before}`;
    const started = Date.now();
    await assert.rejects(run('syft', [], { timeoutMs: 150 }), /ran longer than 1 s/);
    await assert.rejects(run('syft', [], { signal: AbortSignal.timeout(150) }));
    process.env.PATH = before;
    assert.ok(Date.now() - started < 3000);
  });
  it('names a tool that is not installed', async () => {
    const before = process.env.PATH;
    process.env.PATH = temp();
    await assert.rejects(run('trivy', ['--version']), /Trivy is not installed on this server/);
    process.env.PATH = before;
  });
});

describe('checking out a repository', () => {
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', '-C', dir, ...args], { encoding: 'utf8' }).trim();
  const source = temp();
  git(source, 'init', '--quiet', '--initial-branch=main');
  writeFileSync(path.join(source, 'package.json'), '{}');
  symlinkSync('/etc/hosts', path.join(source, 'outside'));
  git(source, 'add', '.');
  git(source, 'commit', '--quiet', '--message', 'First commit');
  const commit = git(source, 'rev-parse', 'HEAD');

  it('fetches a branch and reports its commit', async () => {
    const dir = path.join(temp(), 'repo');
    const result = await checkout(`file://${source}`, 'main', dir, { protocol: 'file' });
    assert.equal(result.commit, commit);
    assert.equal(result.subject, 'First commit');
    assert.equal(await readInside(dir, 'package.json'), '{}');
  });
  it('does not read through a link that leaves the checkout', async () => {
    assert.equal(await readInside(source, 'outside'), null);
    assert.equal(await readInside(source, '../../../../etc/hosts'), null);
  });
  it('only speaks https unless told otherwise', async () => {
    await assert.rejects(checkout(`file://${source}`, 'main', path.join(temp(), 'repo')), /not allowed/);
  });
});
