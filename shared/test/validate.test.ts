import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_POLICY } from '../policy.ts';
import { checkPath, checkPolicy, checkPort, checkRef, checkRepoUrl, checkRunRequest } from '../validate.ts';

describe('repository address', () => {
  it('rebuilds a clean address from the usual forms', () => {
    for (const input of ['https://github.com/owner/repo', ' https://github.com/owner/repo.git ', 'github.com/owner/repo/', 'https://www.github.com/owner/repo']) {
      const result = checkRepoUrl(input);
      assert.ok(result.ok, input);
      assert.equal(result.value.url, 'https://github.com/owner/repo');
    }
  });
  it('refuses anything that could reach a shell, another host or a local file', () => {
    for (const input of [
      '',
      null,
      'https://github.com/owner/repo;rm -rf ~',
      'https://github.com/owner/$(whoami)',
      'https://github.com/owner/repo`id`',
      'https://github.com/owner/repo && id',
      'https://github.com.evil.test/owner/repo',
      'https://github.com@evil.test/owner/repo',
      'https://user:pass@github.com/owner/repo',
      'https://github.com:8443/owner/repo',
      'http://github.com/owner/repo',
      'ext::sh -c id',
      'file:///etc/passwd',
      '--upload-pack=/bin/sh',
      'https://github.com/--upload-pack/repo',
      'https://github.com/owner/repo/tree/main',
      'https://github.com/owner/repo?x=1',
    ]) {
      assert.equal(checkRepoUrl(input).ok, false, String(input));
    }
  });
});

describe('ref', () => {
  it('accepts branches, tags, commits and pull requests', () => {
    for (const ref of ['main', 'release/1.4', 'v1.2.3', 'HEAD', 'pull/12/head', '0e1fc5e', 'feature/a_b+c']) {
      assert.equal(checkRef(ref).ok, true, ref);
    }
  });
  it('refuses options, shell text and names git itself refuses', () => {
    for (const ref of ['', '-x', '--upload-pack=id', 'main; id', 'main && id', 'a|b', 'a b', '$(id)', '`id`', 'a..b', 'a//b', 'a/.b', 'a.lock', 'a/', 'a@{1}', 'a\nb', 'a:b', 'x'.repeat(201)]) {
      assert.equal(checkRef(ref).ok, false, JSON.stringify(ref));
    }
  });
});

describe('other fields', () => {
  it('checks ports and paths', () => {
    assert.equal(checkPort('3000').ok, true);
    for (const port of [0, 65_536, '80; id', '1e3', 3.5, ' ']) assert.equal(checkPort(port).ok, false, String(port));
    assert.equal(checkPath('/api/health').ok, true);
    for (const path of ['health', '//evil.test/x', '/a b', '/x?y=1', '/$(id)']) assert.equal(checkPath(path).ok, false, path);
  });
  it('fills in defaults and reports every bad field at once', () => {
    const good = checkRunRequest({ repoUrl: 'https://github.com/a/b' });
    assert.ok(good.ok);
    assert.deepEqual({ ...good.value, repo: undefined }, { repo: undefined, ref: 'HEAD', port: null, healthPath: null, previewHours: 72, database: false });
    const bad = checkRunRequest({ repoUrl: 'x', ref: '-b', port: 'x', healthPath: 'x', previewHours: 999 });
    assert.ok(!bad.ok);
    assert.deepEqual(Object.keys(bad.errors).sort(), ['healthPath', 'port', 'previewHours', 'ref', 'repoUrl']);
  });
  it('accepts the default policy and refuses a broken one', () => {
    assert.deepEqual(checkPolicy(DEFAULT_POLICY), { ok: true, value: DEFAULT_POLICY });
    for (const change of [
      { version: 2 },
      { severities: { ...DEFAULT_POLICY.severities, critical: 'ignore' } },
      { severities: {} },
      { exploited: undefined },
      { maxExceptionDays: 0 },
      { deniedLicences: ['MIT; DROP TABLE'] },
    ]) {
      assert.equal(checkPolicy({ ...DEFAULT_POLICY, ...change }).ok, false, JSON.stringify(change));
    }
  });
});
