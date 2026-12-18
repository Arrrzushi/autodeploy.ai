import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/*
 * Stand-ins for docker, syft and trivy. They are real programs on the PATH, so
 * the tests cover how this server starts tools and reads what they write. They
 * do not show that a real image builds: that needs Docker.
 */

const SCRIPT = `#!${process.execPath}
const fs = require('node:fs');
const tool = require('node:path').basename(process.argv[1]);
const args = process.argv.slice(2);
const env = process.env;
fs.appendFileSync(env.DOCKER_FAKE_LOG || env.SYFT_FAKE_LOG || env.TRIVY_FAKE_LOG, JSON.stringify({ tool, args }) + '\\n');
const after = (flag) => args[args.indexOf(flag) + 1];
if (tool === 'docker') {
  if (args[0] === 'version') console.log('29.0.0');
  if (args[0] === 'build') {
    console.error('#5 [1/3] FROM node:24-alpine');
    console.error('#6 [2/3] COPY . .');
    console.error('#7 [3/3] RUN npm ci');
    if (env.DOCKER_FAKE_BUILD === 'fail') { console.error('ERROR: npm ci did not complete successfully: exit code: 1'); process.exit(1); }
    fs.writeFileSync(after('--iidfile'), 'sha256:' + 'ab'.repeat(32));
  }
  if (args[0] === 'image') console.log('48211904');
  if (args[0] === 'run') console.log('c0ffee');
  if (args[0] === 'port') {
    if (env.DOCKER_FAKE_CRASH) { console.error('no public port published'); process.exit(1); }
    console.log('127.0.0.1:' + (args[1].endsWith('-preview') && env.DOCKER_FAKE_PREVIEW_PORT || env.DOCKER_FAKE_PORT));
  }
  if (args[0] === 'inspect') console.log(env.DOCKER_FAKE_CRASH ? 'false 2' : 'true 0');
  if (args[0] === 'logs') console.log(env.DOCKER_FAKE_CRASH ? 'panic: no such file' : 'listening');
}
if (tool === 'syft') {
  if (args[0] === 'version') console.log('{"version":"1.38.0"}');
  else fs.copyFileSync(env.SYFT_FAKE_RESULT, after('--output').replace('spdx-json=', ''));
}
if (tool === 'trivy') {
  if (args[0] === '--version') console.log('Version: 0.68.1');
  else fs.copyFileSync(env.TRIVY_FAKE_RESULT, after('--output'));
}
`;

const fixture = (name: string) => path.join(import.meta.dirname, '../../shared/test/fixtures', name);

export function installFakeTools() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'autodeploy-test-'));
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  for (const tool of ['docker', 'syft', 'trivy']) {
    writeFileSync(path.join(bin, tool), SCRIPT);
    chmodSync(path.join(bin, tool), 0o755);
  }
  const log = path.join(dir, 'calls.jsonl');
  writeFileSync(log, '');
  Object.assign(process.env, {
    PATH: `${bin}:${process.env.PATH}`,
    DOCKER_FAKE_LOG: log,
    SYFT_FAKE_LOG: log,
    TRIVY_FAKE_LOG: log,
    SYFT_FAKE_RESULT: fixture('syft.spdx.json'),
    TRIVY_FAKE_RESULT: fixture('trivy.json'),
  });
  return {
    dir,
    calls: () =>
      readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { tool: string; args: string[] }),
    write(name: string, content: string) {
      const file = path.join(dir, name);
      writeFileSync(file, content);
      return file;
    },
  };
}
