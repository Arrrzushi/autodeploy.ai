import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { DEFAULT_POLICY, makeException, thresholdPolicy } from '../../shared/policy.ts';
import { buildRecord } from '../../shared/record.ts';
import { GATES } from '../../shared/types.ts';
import { deriveRun, prepareHashes } from '../src/sample/derive.ts';
import { FRONT_PAGE_RUN, RECORDINGS } from '../src/sample/recordings.ts';
import { sceneOf } from '../src/scene/goal.ts';

const NOW = new Date('2026-12-18T12:00:00Z');
const outcome = (id: string, policy = DEFAULT_POLICY) => {
  const run = deriveRun(RECORDINGS.find((r) => r.id === id)!, policy, [], NOW);
  return [run.status, GATES.find((g) => run.gates[g].status === 'held') ?? null];
};

describe('sample runs', () => {
  before(() => prepareHashes(RECORDINGS));

  it('end where the default policy says they end', () => {
    assert.deepEqual(outcome('sampleclean1'), ['released', null]);
    assert.deepEqual(outcome('sampleawait1'), ['held', 'vulnerabilities']);
    assert.deepEqual(outcome('samplesmoke1'), ['held', 'smoke']);
    assert.deepEqual(outcome('samplecrit01'), ['held', 'vulnerabilities']);
  });

  it('follow the slider on the front page', () => {
    const held = (level: Parameters<typeof thresholdPolicy>[0]) => outcome(FRONT_PAGE_RUN.id, thresholdPolicy(level))[0];
    assert.deepEqual([null, 'critical', 'high', 'medium', 'low'].map((l) => held(l as 'high' | null)), ['released', 'released', 'held', 'held', 'held']);
  });

  it('release with an exception, and the record carries it', () => {
    const finding = FRONT_PAGE_RUN.findings.find((f) => f.severity === 'high')!;
    const exception = makeException(
      { vulnerability: finding.id, package: finding.package, reason: 'Templates are not used.', approvedBy: 'Asha', expiresOn: '2026-12-30' },
      'x',
      NOW,
    );
    const run = deriveRun(FRONT_PAGE_RUN, DEFAULT_POLICY, [exception], NOW);
    assert.equal(run.status, 'released');
    const record = buildRecord(run, DEFAULT_POLICY, NOW);
    assert.equal(record.sample, true);
    assert.equal(record.exceptions.length, 1);
    assert.match(record.inventory.hash, /^sha256:[0-9a-f]{64}$/);
    assert.equal(record.findings.length, FRONT_PAGE_RUN.findings.length);
  });

  it('refuse a record for a held run', () => {
    const run = deriveRun(FRONT_PAGE_RUN, DEFAULT_POLICY, [], NOW);
    assert.throws(() => buildRecord(run, DEFAULT_POLICY, NOW), /has not passed/);
  });

  it('show only what has happened so far', () => {
    const run = deriveRun(FRONT_PAGE_RUN, DEFAULT_POLICY, [], NOW, { gate: 1, share: 0.5 });
    assert.equal(run.gates.build.status, 'running');
    assert.equal(run.evidence.build, undefined);
    assert.equal(run.gates.smoke.status, 'waiting');
    assert.deepEqual(sceneOf(run).goal.station, 1);
  });

  it('put the boat where the run is', () => {
    const at = (id: string) => sceneOf(deriveRun(RECORDINGS.find((r) => r.id === id)!, DEFAULT_POLICY, [], NOW));
    assert.equal(at('sampleclean1').goal.station, 6);
    assert.deepEqual([at('samplesmoke1').goal.station, at('samplesmoke1').held], [2, 2]);
    assert.ok(at('samplecrit01').goal.fill < 0.9);
  });
});
