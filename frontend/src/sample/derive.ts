import { checkInventory, checkSmoke, checkVulnerabilities, type Verdict } from '../../../shared/policy.ts';
import { inventoryHash } from '../../../shared/record.ts';
import { GATES, type Evidence, type Exception, type GateId, type GateState, type Policy, type Run } from '../../../shared/types.ts';
import { SAMPLE_REPO, toLogLines, type Recording } from './recordings.ts';

/** A moment in a run: which gate is being worked on, and how far it is. */
export interface Moment {
  gate: number;
  share: number;
}
export const END: Moment = { gate: GATES.length, share: 0 };

const PASS: Verdict = { pass: true, reasons: [] };

/**
 * Turns a recording into a run, with today's policy and exceptions. The verdicts
 * are not recorded: the same policy code the server uses works them out here.
 */
export function deriveRun(
  rec: Recording,
  policy: Policy,
  exceptions: readonly Exception[],
  now: Date,
  moment: Moment = END,
): Run {
  const own = [...exceptions];
  const gates = {} as Record<GateId, GateState>;
  const evidence: Evidence = {};
  const logs: Run['logs'] = [];
  let clock = Date.parse(rec.createdAt);
  let stopped = false;
  let status: Run['status'] = 'running';
  let finished: number | null = null;

  GATES.forEach((id, i) => {
    if (stopped || i > moment.gate) {
      gates[id] = { status: 'waiting', progress: 0, reasons: [] };
      return;
    }
    const startedAt = new Date(clock).toISOString();
    if (i === moment.gate && moment.share < 1) {
      logs.push(...toLogLines(rec, id, moment.share, clock));
      gates[id] = { status: 'running', progress: moment.share, reasons: [], startedAt };
      stopped = true;
      return;
    }
    logs.push(...toLogLines(rec, id, 1, clock));
    clock += rec.seconds[id] * 1000;
    addEvidence(evidence, rec, id, clock);
    const verdict = judge(id, evidence, policy, own, now);
    gates[id] = {
      status: verdict.pass ? 'passed' : 'held',
      progress: 1,
      reasons: verdict.reasons,
      startedAt,
      endedAt: new Date(clock).toISOString(),
    };
    if (!verdict.pass) {
      stopped = true;
      status = 'held';
      finished = clock;
    }
  });
  if (GATES.every((id) => gates[id].status === 'passed')) {
    status = 'released';
    const decided = own.map((e) => Date.parse(e.approvedAt));
    finished = Math.max(clock, ...decided);
  }
  return {
    id: rec.id,
    sample: true,
    repoUrl: SAMPLE_REPO.url,
    repoName: SAMPLE_REPO.name,
    ref: rec.ref,
    commit: rec.commit,
    subject: rec.subject,
    previewHours: 72,
    database: false,
    status,
    createdAt: rec.createdAt,
    finishedAt: finished === null ? null : new Date(finished).toISOString(),
    gates,
    evidence,
    exceptions: own,
    logs,
  };
}

function addEvidence(evidence: Evidence, rec: Recording, gate: GateId, at: number): void {
  switch (gate) {
    case 'plan':
      evidence.plan = rec.plan;
      break;
    case 'build':
      evidence.build = { imageDigest: rec.image.digest, imageRef: `autodeploy/${rec.id}:run`, sizeBytes: rec.image.sizeBytes };
      break;
    case 'smoke':
      evidence.smoke = { checks: rec.checks };
      break;
    case 'inventory':
      evidence.inventory = { components: rec.components, tool: 'Syft (sample)', hash: hashes.get(rec.id) ?? '' };
      break;
    case 'vulnerabilities':
      evidence.vulnerabilities = {
        findings: rec.findings,
        tool: 'Trivy (sample)',
        targets: 2,
        scannedAt: new Date(at).toISOString(),
        exploitedListDate: '2026-12-17',
      };
      break;
    case 'preview':
      evidence.preview = { url: null, expiresAt: new Date(at + 72 * 3_600_000).toISOString() };
      break;
  }
}

function judge(gate: GateId, evidence: Evidence, policy: Policy, exceptions: readonly Exception[], now: Date): Verdict {
  if (gate === 'smoke') return checkSmoke(evidence.smoke?.checks);
  if (gate === 'inventory') return checkInventory(evidence.inventory, policy);
  if (gate === 'vulnerabilities') return checkVulnerabilities(evidence.vulnerabilities, policy, exceptions, now);
  return PASS;
}

const hashes = new Map<string, string>();

/** Hashes are computed, not stored, so the record can be checked against the list on screen. */
export async function prepareHashes(recordings: readonly Recording[]): Promise<void> {
  await Promise.all(
    recordings.map(async (rec) => {
      hashes.set(rec.id, await inventoryHash(rec.components));
    }),
  );
}
