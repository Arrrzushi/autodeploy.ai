import {
  SEVERITIES,
  type Component,
  type Exception,
  type Finding,
  type InventoryEvidence,
  type Policy,
  type Severity,
  type SmokeCheck,
  type VulnerabilityEvidence,
} from './types.ts';

/*
 * The policy engine. Pure functions, no clock and no I/O, so the server, the
 * web app and the tests all reach the same answer from the same evidence.
 *
 * One rule matters more than the others: missing evidence is never a pass.
 */

export const DEFAULT_POLICY: Policy = {
  version: 1,
  severities: {
    critical: 'hold',
    high: 'exception',
    medium: 'record',
    low: 'record',
    unknown: 'exception',
  },
  exploited: 'hold',
  unfixed: 'follow',
  deniedLicences: ['AGPL-3.0-only', 'AGPL-3.0-or-later', 'SSPL-1.0'],
  maxExceptionDays: 30,
};

export interface Verdict {
  pass: boolean;
  reasons: string[];
}

export interface FindingDecision {
  finding: Finding;
  decision: 'hold' | 'needs-exception' | 'exception' | 'recorded';
  why: string;
  exception?: Exception;
}

export interface VulnerabilityVerdict extends Verdict {
  decisions: FindingDecision[];
}

const DAY = 86_400_000;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function activeException(
  finding: Finding,
  exceptions: readonly Exception[],
  now: Date,
): Exception | undefined {
  return exceptions.find(
    (e) =>
      e.vulnerability === finding.id &&
      e.package === finding.package &&
      Date.parse(e.expiresAt) > now.getTime(),
  );
}

export function decideFinding(
  finding: Finding,
  policy: Policy,
  exceptions: readonly Exception[],
  now: Date,
): FindingDecision {
  if (finding.exploited === true && policy.exploited === 'hold') {
    return { finding, decision: 'hold', why: 'On the known exploited list. No exceptions.' };
  }
  if (!finding.fixed && policy.unfixed === 'record') {
    return { finding, decision: 'recorded', why: 'No fix published. Goes on the record.' };
  }
  const rule = policy.severities[finding.severity];
  if (rule === 'record') {
    return { finding, decision: 'recorded', why: 'Allowed by policy. Goes on the record.' };
  }
  if (rule === 'hold') {
    return { finding, decision: 'hold', why: `Policy holds every ${finding.severity} finding.` };
  }
  const exception = activeException(finding, exceptions, now);
  if (exception) {
    return {
      finding,
      decision: 'exception',
      why: `Allowed until ${exception.expiresAt.slice(0, 10)} by ${exception.approvedBy}.`,
      exception,
    };
  }
  const lapsed = exceptions.some(
    (e) => e.vulnerability === finding.id && e.package === finding.package,
  );
  return {
    finding,
    decision: 'needs-exception',
    why: lapsed ? 'Its exception has expired.' : 'Needs a reason and an end date.',
  };
}

function describe(finding: Finding): string {
  const fix = finding.fixed ? `Fixed in ${finding.fixed}.` : 'No fix published yet.';
  const exploited = finding.exploited ? ' It is being exploited.' : '';
  const level = finding.severity === 'unknown' ? 'has no severity rating' : `is ${finding.severity}`;
  return `${finding.id} in ${finding.package} ${finding.installed} ${level}.${exploited} ${fix}`;
}

export function checkVulnerabilities(
  evidence: VulnerabilityEvidence | undefined,
  policy: Policy,
  exceptions: readonly Exception[],
  now: Date,
): VulnerabilityVerdict {
  if (!evidence) {
    return { pass: false, reasons: ['There is no scan result, so nothing can be let through.'], decisions: [] };
  }
  if (evidence.targets < 1) {
    return {
      pass: false,
      reasons: ['The scanner found nothing it could check in this image.'],
      decisions: [],
    };
  }
  const order = (d: FindingDecision) =>
    (d.finding.exploited ? 0 : 1) * 10 + SEVERITIES.indexOf(d.finding.severity);
  const decisions = evidence.findings
    .map((f) => decideFinding(f, policy, exceptions, now))
    .sort((a, b) => order(a) - order(b) || a.finding.package.localeCompare(b.finding.package));
  const blocking = decisions.filter((d) => d.decision === 'hold' || d.decision === 'needs-exception');
  return { pass: blocking.length === 0, reasons: blocking.map((d) => describe(d.finding)), decisions };
}

/** Splits an SPDX expression into the licences you must comply with. */
function licenceHeld(expression: string, denied: ReadonlySet<string>): boolean {
  // "MIT OR AGPL-3.0-only" offers a choice, so it is held only if every choice is denied.
  return expression
    .replace(/[()]/g, ' ')
    .split(/\s+OR\s+/i)
    .every((choice) =>
      choice.split(/\s+AND\s+/i).some((id) => denied.has(id.trim().toLowerCase())),
    );
}

export function deniedComponents(components: readonly Component[], policy: Policy): Component[] {
  const denied = new Set(policy.deniedLicences.map((l) => l.trim().toLowerCase()));
  if (denied.size === 0) return [];
  return components.filter((c) => c.licence !== null && licenceHeld(c.licence, denied));
}

export function checkInventory(evidence: InventoryEvidence | undefined, policy: Policy): Verdict {
  if (!evidence || evidence.components.length === 0) {
    return { pass: false, reasons: ['The inventory is empty, so nobody could say what shipped.'] };
  }
  const denied = deniedComponents(evidence.components, policy);
  return {
    pass: denied.length === 0,
    reasons: denied.map((c) => `${c.name} ${c.version} is licensed ${c.licence}, which the policy holds.`),
  };
}

export function checkSmoke(checks: readonly SmokeCheck[] | undefined): Verdict {
  if (!checks || checks.length === 0) return { pass: false, reasons: ['No smoke test ran.'] };
  const failed = checks.filter((c) => !c.ok);
  return {
    pass: failed.length === 0,
    reasons: failed.map((c) => `${c.name}: expected ${c.expected}, got ${c.actual}.`),
  };
}

export interface ExceptionDraft {
  vulnerability: string;
  package: string;
  reason: string;
  approvedBy: string;
  /** Calendar date, YYYY-MM-DD. The exception lasts until the end of that day in UTC. */
  expiresOn: string;
}

export function checkExceptionDraft(
  draft: ExceptionDraft,
  finding: Finding | undefined,
  policy: Policy,
  now: Date,
): Partial<Record<keyof ExceptionDraft, string>> {
  const errors: Partial<Record<keyof ExceptionDraft, string>> = {};
  if (!finding) {
    errors.vulnerability = 'This run has no such finding.';
  } else {
    const { decision } = decideFinding(finding, policy, [], now);
    if (decision === 'hold') errors.vulnerability = 'The policy accepts no exception for this one.';
    if (decision === 'recorded') errors.vulnerability = 'The policy already lets this through.';
  }
  if (draft.reason.trim().length < 12) errors.reason = 'Say why in at least 12 characters.';
  if (draft.reason.length > 500) errors.reason = 'Keep the reason under 500 characters.';
  if (draft.approvedBy.trim().length < 2) errors.approvedBy = 'Enter the name of the person deciding.';
  if (draft.approvedBy.length > 80) errors.approvedBy = 'Keep the name under 80 characters.';
  const end = endOfDay(draft.expiresOn);
  if (end === null) errors.expiresOn = 'Pick an end date.';
  else if (end <= now.getTime()) errors.expiresOn = 'Pick a date that has not passed.';
  else if (end > now.getTime() + (policy.maxExceptionDays + 1) * DAY) {
    errors.expiresOn = `The policy allows ${plural(policy.maxExceptionDays, 'day')} at most.`;
  }
  return errors;
}

function endOfDay(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const end = Date.parse(`${date}T23:59:59.000Z`);
  // Date.parse rolls 2026-02-31 over in some engines, so compare it back.
  return Number.isNaN(end) || new Date(end).toISOString().slice(0, 10) !== date ? null : end;
}

export function makeException(draft: ExceptionDraft, id: string, now: Date): Exception {
  return {
    id,
    vulnerability: draft.vulnerability,
    package: draft.package,
    reason: draft.reason.trim(),
    approvedBy: draft.approvedBy.trim(),
    approvedAt: now.toISOString(),
    expiresAt: `${draft.expiresOn}T23:59:59.000Z`,
  };
}

/** A policy that holds everything rated at or above one level. Used by the front page. */
export function thresholdPolicy(lowestHeld: Severity | null): Policy {
  const severities = { ...DEFAULT_POLICY.severities };
  const cut = lowestHeld === null ? -1 : SEVERITIES.indexOf(lowestHeld);
  SEVERITIES.forEach((s, i) => {
    severities[s] = i <= cut ? 'hold' : 'record';
  });
  return { ...DEFAULT_POLICY, severities };
}

export function countBySeverity(findings: readonly Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
  for (const f of findings) counts[f.severity] += 1;
  return counts;
}
