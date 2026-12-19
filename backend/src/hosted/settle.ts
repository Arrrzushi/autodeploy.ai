import { checkInventory, checkSmoke, checkVulnerabilities, type Verdict } from '../../../shared/policy.ts';
import { GATES, type GateId, type Policy, type Run } from '../../../shared/types.ts';

export interface Collected {
  /** How many gates have evidence, counted from the first. */
  step: number;
  /** Why the gate after those failed, when it did. */
  failedReason: string | null;
  /** The job has sent its last report. */
  ended: boolean;
}

/** The same policy code as everywhere else. A gate without evidence does not open. */
function judge(gate: GateId, run: Run, policy: Policy, now: Date): Verdict {
  const { plan, build, smoke, inventory, vulnerabilities, preview } = run.evidence;
  const present = (there: unknown): Verdict => (there ? { pass: true, reasons: [] } : { pass: false, reasons: ['There is no evidence for this gate.'] });
  switch (gate) {
    case 'plan':
      return present(plan && run.commit);
    case 'build':
      return present(build);
    case 'smoke':
      return checkSmoke(smoke?.checks);
    case 'inventory':
      return checkInventory(inventory, policy);
    case 'vulnerabilities':
      return checkVulnerabilities(vulnerabilities, policy, run.exceptions, now);
    case 'preview':
      return present(preview?.proof);
  }
}

/**
 * Works out the state of every gate from the evidence alone. The job collects
 * evidence for later gates even when an earlier one is shut, so that an exception
 * or a new policy needs no second build. That evidence opens nothing by itself:
 * a gate after a shut one always reads as not reached.
 *
 * Returns true when every gate is open.
 */
export function settle(run: Run, collected: Collected, policy: Policy, now: Date): boolean {
  let shut = false;
  GATES.forEach((id, i) => {
    const gate = run.gates[id];
    if (shut) {
      gate.status = 'waiting';
      gate.reasons = [];
      return;
    }
    if (i < collected.step) {
      const verdict = judge(id, run, policy, now);
      gate.status = verdict.pass ? 'passed' : 'held';
      gate.reasons = verdict.reasons;
      gate.progress = 1;
      shut = !verdict.pass;
      return;
    }
    shut = true;
    if (collected.ended) {
      gate.status = 'failed';
      gate.reasons = [collected.failedReason ?? 'The job stopped before this gate.'];
    } else {
      gate.status = gate.startedAt ? 'running' : 'waiting';
      gate.reasons = [];
    }
  });
  if (!collected.ended) return false;
  const stuck = GATES.find((g) => run.gates[g].status === 'held' || run.gates[g].status === 'failed');
  if (!stuck) return true;
  run.status = run.gates[stuck].status === 'held' ? 'held' : 'failed';
  run.finishedAt = now.toISOString();
  return false;
}
