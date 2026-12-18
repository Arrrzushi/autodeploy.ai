import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  checkExceptionDraft,
  checkInventory,
  checkSmoke,
  checkVulnerabilities,
  DEFAULT_POLICY,
  deniedComponents,
  makeException,
  thresholdPolicy,
} from '../policy.ts';
import type { Component, Finding, Policy, Severity, VulnerabilityEvidence } from '../types.ts';

const NOW = new Date('2026-12-18T12:00:00Z');

const finding = (severity: Severity, over: Partial<Finding> = {}): Finding => ({
  id: 'CVE-2026-0001',
  package: 'left',
  installed: '1.0.0',
  fixed: '1.0.1',
  severity,
  title: 'Test finding',
  url: null,
  exploited: false,
  ...over,
});
const scan = (...findings: Finding[]): VulnerabilityEvidence => ({
  findings,
  targets: 1,
  tool: 'Trivy 0.0.0',
  scannedAt: NOW.toISOString(),
  exploitedListDate: '2026-12-17',
});
const draft = { vulnerability: 'CVE-2026-0001', package: 'left', reason: 'The code path is not used.', approvedBy: 'Asha', expiresOn: '2026-12-28' };

describe('vulnerability gate', () => {
  it('holds when there is no scan at all', () => {
    assert.equal(checkVulnerabilities(undefined, DEFAULT_POLICY, [], NOW).pass, false);
  });

  it('holds when the scanner looked at nothing', () => {
    const verdict = checkVulnerabilities({ ...scan(), targets: 0 }, DEFAULT_POLICY, [], NOW);
    assert.equal(verdict.pass, false);
    assert.match(verdict.reasons[0]!, /nothing it could check/);
  });

  it('passes a clean scan', () => {
    assert.equal(checkVulnerabilities(scan(), DEFAULT_POLICY, [], NOW).pass, true);
  });

  it('holds a critical finding even with an exception on file', () => {
    const exception = makeException(draft, 'e1', NOW);
    const verdict = checkVulnerabilities(scan(finding('critical')), DEFAULT_POLICY, [exception], NOW);
    assert.equal(verdict.pass, false);
    assert.equal(verdict.decisions[0]!.decision, 'hold');
    assert.match(verdict.reasons[0]!, /CVE-2026-0001 in left 1\.0\.0 is critical\. Fixed in 1\.0\.1\./);
  });

  it('lets a high finding through only while its exception lasts', () => {
    const exception = makeException(draft, 'e1', NOW);
    const evidence = scan(finding('high'));
    assert.equal(checkVulnerabilities(evidence, DEFAULT_POLICY, [], NOW).pass, false);
    assert.equal(checkVulnerabilities(evidence, DEFAULT_POLICY, [exception], NOW).pass, true);
    const later = checkVulnerabilities(evidence, DEFAULT_POLICY, [exception], new Date('2026-12-29T00:00:00Z'));
    assert.equal(later.pass, false);
    assert.match(later.decisions[0]!.why, /expired/);
  });

  it('does not stretch an exception to another package', () => {
    const exception = makeException(draft, 'e1', NOW);
    const verdict = checkVulnerabilities(scan(finding('high', { package: 'right' })), DEFAULT_POLICY, [exception], NOW);
    assert.equal(verdict.pass, false);
  });

  it('holds an exploited finding whatever its severity', () => {
    const evidence = scan(finding('low', { exploited: true }));
    assert.equal(checkVulnerabilities(evidence, DEFAULT_POLICY, [], NOW).pass, false);
    assert.equal(checkVulnerabilities(evidence, { ...DEFAULT_POLICY, exploited: 'follow' }, [], NOW).pass, true);
  });

  it('can record findings that have no fix, but not exploited ones', () => {
    const policy: Policy = { ...DEFAULT_POLICY, unfixed: 'record' };
    assert.equal(checkVulnerabilities(scan(finding('critical', { fixed: null })), policy, [], NOW).pass, true);
    assert.equal(checkVulnerabilities(scan(finding('critical', { fixed: null, exploited: true })), policy, [], NOW).pass, false);
  });

  it('treats an unrated finding as something to look at', () => {
    assert.equal(checkVulnerabilities(scan(finding('unknown')), DEFAULT_POLICY, [], NOW).pass, false);
  });

  it('lists the worst finding first', () => {
    const verdict = checkVulnerabilities(
      scan(finding('low', { id: 'A' }), finding('critical', { id: 'B' }), finding('medium', { id: 'C', exploited: true })),
      DEFAULT_POLICY,
      [],
      NOW,
    );
    assert.deepEqual(verdict.decisions.map((d) => d.finding.id), ['C', 'B', 'A']);
  });
});

describe('threshold policy', () => {
  const evidence = scan(finding('medium'));
  it('holds at or above the chosen level and never below', () => {
    assert.equal(checkVulnerabilities(evidence, thresholdPolicy('high'), [], NOW).pass, true);
    assert.equal(checkVulnerabilities(evidence, thresholdPolicy('medium'), [], NOW).pass, false);
    assert.equal(checkVulnerabilities(evidence, thresholdPolicy('low'), [], NOW).pass, false);
    assert.equal(checkVulnerabilities(evidence, thresholdPolicy(null), [], NOW).pass, true);
  });
});

describe('exceptions', () => {
  const target = finding('high');
  it('accepts a reason, a name and a date in range', () => {
    assert.deepEqual(checkExceptionDraft(draft, target, DEFAULT_POLICY, NOW), {});
  });
  it('accepts the last allowed day and refuses the day after', () => {
    assert.deepEqual(checkExceptionDraft({ ...draft, expiresOn: '2027-01-17' }, target, DEFAULT_POLICY, NOW), {});
    assert.ok(checkExceptionDraft({ ...draft, expiresOn: '2027-01-18' }, target, DEFAULT_POLICY, NOW).expiresOn);
  });
  it('explains every gap', () => {
    const errors = checkExceptionDraft({ ...draft, reason: 'ok', approvedBy: '', expiresOn: '2026-02-31' }, target, DEFAULT_POLICY, NOW);
    assert.deepEqual(Object.keys(errors).sort(), ['approvedBy', 'expiresOn', 'reason']);
  });
  it('refuses a past date, an unknown finding and a critical one', () => {
    assert.ok(checkExceptionDraft({ ...draft, expiresOn: '2026-12-17' }, target, DEFAULT_POLICY, NOW).expiresOn);
    assert.ok(checkExceptionDraft(draft, undefined, DEFAULT_POLICY, NOW).vulnerability);
    assert.ok(checkExceptionDraft(draft, finding('critical'), DEFAULT_POLICY, NOW).vulnerability);
  });
});

describe('inventory and smoke gates', () => {
  const part = (licence: string | null): Component => ({ name: 'x', version: '1', type: 'npm', licence, purl: null });
  it('holds an empty inventory and an empty smoke test', () => {
    assert.equal(checkInventory({ components: [], tool: 'Syft', hash: '' }, DEFAULT_POLICY).pass, false);
    assert.equal(checkSmoke([]).pass, false);
  });
  it('reads licence choices and combinations', () => {
    const denied = (l: string) => deniedComponents([part(l)], DEFAULT_POLICY).length;
    assert.equal(denied('AGPL-3.0-only'), 1);
    assert.equal(denied('(MIT OR AGPL-3.0-only)'), 0);
    assert.equal(denied('MIT AND AGPL-3.0-only'), 1);
    assert.equal(denied('agpl-3.0-ONLY'), 1);
    assert.equal(denied('LGPL-3.0-only'), 0);
  });
  it('says what the smoke test expected', () => {
    const verdict = checkSmoke([{ name: 'GET /health', expected: '200 to 299', actual: '503', ok: false, ms: 4 }]);
    assert.deepEqual(verdict.reasons, ['GET /health: expected 200 to 299, got 503.']);
  });
});
