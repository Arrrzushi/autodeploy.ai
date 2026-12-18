import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseSpdx, parseTrivy, ScanFormatError } from '../scan.ts';

const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

describe('Syft SPDX', () => {
  it('lists each component once and leaves the image itself out', () => {
    const components = parseSpdx(read('syft.spdx.json'));
    assert.deepEqual(
      components.map((c) => [c.name, c.version, c.type, c.licence]),
      [
        ['lodash', '4.17.21', 'npm', 'MIT'],
        ['musl', '1.2.5-r13', 'apk', 'MIT'],
        ['node', '24.24.0', 'generic', null],
      ],
    );
  });
  it('throws on a file that is not an inventory', () => {
    for (const bad of ['', '{', '[]', '{}', '{"spdxVersion":"SPDX-2.3"}', 'null']) {
      assert.throws(() => parseSpdx(bad), ScanFormatError, bad);
    }
  });
});

describe('Trivy JSON', () => {
  it('reads findings, missing fixes and unknown severities', () => {
    const { findings, targets } = parseTrivy(read('trivy.json'), new Set(['CVE-2026-82417']));
    assert.equal(targets, 2);
    assert.deepEqual(
      findings.map((f) => [f.id, f.package, f.fixed, f.severity, f.exploited]),
      [
        ['CVE-2026-4800', 'lodash', '4.18.0', 'high', false],
        ['CVE-2026-82417', 'qs', null, 'medium', true],
        ['GHSA-0000-0000-0000', 'example', null, 'unknown', false],
      ],
    );
  });
  it('keeps "not checked" apart from "not exploited"', () => {
    assert.equal(parseTrivy(read('trivy.json')).findings[0]!.exploited, null);
  });
  it('reports zero targets when Trivy recognised nothing', () => {
    assert.deepEqual(parseTrivy('{"SchemaVersion":2,"ArtifactName":"x"}'), { findings: [], targets: 0 });
  });
  it('throws instead of answering zero problems', () => {
    for (const bad of ['', '{"SchemaVersion":2', '{}', '{"SchemaVersion":1,"Results":[]}', '{"SchemaVersion":2,"Results":{}}', '{"SchemaVersion":2,"Results":[{"Vulnerabilities":[{}]}]}']) {
      assert.throws(() => parseTrivy(bad), ScanFormatError, bad);
    }
  });
});
