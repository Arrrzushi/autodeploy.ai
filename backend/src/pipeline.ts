import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkExceptionDraft,
  checkInventory,
  checkSmoke,
  checkVulnerabilities,
  makeException,
  type ExceptionDraft,
  type Verdict,
} from '../../shared/policy.ts';
import { buildRecord } from '../../shared/record.ts';
import { GATES, type GateId, type GateState, type PreviewProof, type Run } from '../../shared/types.ts';
import type { RunRequest } from '../../shared/validate.ts';
import type { Config } from './config.ts';
import { buildImage, buildProgress, containerLogs, imageRef, smokeTest, startStack, stopStack, untilItAnswers } from './docker.ts';
import { RequestError } from './errors.ts';
import { makePlan } from './plan.ts';
import { checkout } from './repo.ts';
import { exploitedList, scanImage, takeInventory, type ExploitedList } from './scan.ts';
import type { Signer } from './signing.ts';
import { newRunId, type Store } from './store.ts';

export interface PipelineDeps {
  store: Pick<Store, 'saveRun' | 'getRun' | 'listRuns' | 'getPolicy' | 'saveRecord'>;
  /** Null when another server signs. The run then ends after its last gate, without a record. */
  signer: Signer | null;
  config: Pick<Config, 'dataDir' | 'previewHost' | 'model'>;
  /** Looks at the preview and takes it down, for a machine that will not be there later. */
  prove?: (address: string) => Promise<PreviewProof>;
  /** Replaced in tests so they need no network. */
  fetchRepo?: typeof checkout;
  fetchExploited?: () => Promise<ExploitedList | null>;
  smokeTimeoutMs?: number;
}

interface Job {
  run: Run;
  abort: AbortController;
}

const MAX_LOG_LINES = 4000;

class Held extends Error {
  readonly reasons: string[];
  constructor(reasons: string[]) {
    super(reasons[0] ?? 'Held');
    this.reasons = reasons;
  }
}

export const gateState = (): GateState => ({ status: 'waiting', progress: 0, reasons: [] });

export const newRun = (id: string, request: RunRequest): Run => ({
  id,
  sample: false,
  repoUrl: request.repo.url,
  repoName: `${request.repo.owner}/${request.repo.name}`,
  ref: request.ref,
  commit: null,
  subject: null,
  previewHours: request.previewHours,
  database: request.database,
  status: 'queued',
  createdAt: new Date().toISOString(),
  finishedAt: null,
  gates: Object.fromEntries(GATES.map((g) => [g, gateState()])) as Run['gates'],
  evidence: {},
  exceptions: [],
  logs: [],
});

/** Runs the gates in order, one deploy at a time. A gate opens only when its own check passes. */
export class Pipeline {
  private readonly deps: PipelineDeps;
  private readonly jobs = new Map<string, Job>();
  private chain: Promise<void> = Promise.resolve();

  constructor(deps: PipelineDeps) {
    this.deps = deps;
  }

  /** The live copy while a run is moving, otherwise the stored one. */
  async get(id: string): Promise<Run | null> {
    return this.jobs.get(id)?.run ?? this.deps.store.getRun(id);
  }

  async list(): Promise<Run[]> {
    return (await this.deps.store.listRuns()).map((r) => this.jobs.get(r.id)?.run ?? r);
  }

  /** Resolves when nothing is queued or running. */
  idle(): Promise<void> {
    return this.chain;
  }

  async start(request: RunRequest, id = newRunId()): Promise<Run> {
    const run = newRun(id, request);
    const job = { run, abort: new AbortController() };
    await this.deps.store.saveRun(run);
    this.enqueue(job, () => this.runFromStart(job, request));
    return run;
  }

  /** Adds a dated exception to a held run, then checks the gate again. */
  async addException(id: string, draft: ExceptionDraft): Promise<Run> {
    const run = await this.heldRun(id, 'vulnerabilities');
    const policy = await this.deps.store.getPolicy();
    const now = new Date();
    const finding = run.evidence.vulnerabilities?.findings.find(
      (f) => f.id === draft.vulnerability && f.package === draft.package,
    );
    const errors = checkExceptionDraft(draft, finding, policy, now);
    if (Object.keys(errors).length > 0) throw new RequestError(400, 'The exception is not complete.', errors);
    run.exceptions = [
      ...run.exceptions.filter((e) => e.vulnerability !== draft.vulnerability || e.package !== draft.package),
      makeException(draft, randomUUID(), now),
    ];
    this.log(run, 'vulnerabilities', `Exception for ${draft.vulnerability} in ${draft.package} until ${draft.expiresOn}, by ${draft.approvedBy.trim()}`);
    return this.recheck(id, run);
  }

  /** Checks the evidence of a held run against the policy as it is now. Nothing is built again. */
  async recheck(id: string, known?: Run): Promise<Run> {
    const run = known ?? (await this.heldRun(id));
    const gate = GATES.find((g) => run.gates[g].status === 'held');
    if (gate !== 'inventory' && gate !== 'vulnerabilities') {
      throw new RequestError(409, 'Only the inventory and vulnerability gates can be checked again. Start a new run.');
    }
    const policy = await this.deps.store.getPolicy();
    const verdict: Verdict =
      gate === 'inventory'
        ? checkInventory(run.evidence.inventory, policy)
        : checkVulnerabilities(run.evidence.vulnerabilities, policy, run.exceptions, new Date());
    if (!verdict.pass) {
      run.gates[gate].reasons = verdict.reasons;
      await this.deps.store.saveRun(run);
      return run;
    }
    run.gates[gate] = { ...run.gates[gate], status: 'passed', progress: 1, reasons: [], endedAt: new Date().toISOString() };
    run.status = 'queued';
    run.finishedAt = null;
    const job: Job = { run, abort: new AbortController() };
    await this.deps.store.saveRun(run);
    this.enqueue(job, () => this.runAfterInventory(job, gate));
    return run;
  }

  /** Stops a moving run, or takes down the preview of a finished one. */
  async stop(id: string): Promise<Run> {
    const job = this.jobs.get(id);
    if (job) {
      job.abort.abort();
      return job.run;
    }
    const run = await this.deps.store.getRun(id);
    if (!run) throw new RequestError(404, 'There is no run with that id.');
    const preview = run.evidence.preview;
    if (run.status !== 'released' || !preview || preview.stoppedAt) throw new RequestError(409, 'Nothing is running for this deploy.');
    await this.stopPreview(run);
    return run;
  }

  /** Called on a timer. Takes down previews whose time is up. */
  async reap(now = new Date()): Promise<number> {
    let stopped = 0;
    for (const run of await this.deps.store.listRuns(1000)) {
      const preview = run.evidence.preview;
      if (run.status !== 'released' || !preview || preview.stoppedAt || Date.parse(preview.expiresAt) > now.getTime()) continue;
      try {
        await this.stopPreview(run);
        stopped += 1;
      } catch (error) {
        console.error(`Could not stop the preview of ${run.id}:`, error);
      }
    }
    return stopped;
  }

  /** Runs that were moving when the server stopped cannot be picked up, so they say so. */
  async recover(): Promise<void> {
    for (const run of await this.deps.store.listRuns(1000)) {
      if (run.status !== 'running' && run.status !== 'queued') continue;
      const gate = GATES.find((g) => run.gates[g].status !== 'passed') ?? 'plan';
      this.close(run, gate, 'failed', ['The server restarted during this gate. Start the run again.']);
      await this.deps.store.saveRun(run);
    }
  }

  private async stopPreview(run: Run): Promise<void> {
    await stopStack(run.id, 'preview');
    run.evidence.preview = { ...run.evidence.preview!, stoppedAt: new Date().toISOString(), url: null };
    await this.deps.store.saveRun(run);
  }

  private async heldRun(id: string, gate?: GateId): Promise<Run> {
    if (this.jobs.has(id)) throw new RequestError(409, 'This run is still moving.');
    const run = await this.deps.store.getRun(id);
    if (!run) throw new RequestError(404, 'There is no run with that id.');
    if (run.status !== 'held' || (gate && run.gates[gate].status !== 'held')) {
      throw new RequestError(409, gate ? `This run is not held at the ${gate} gate.` : 'This run is not held.');
    }
    return run;
  }

  private enqueue(job: Job, work: () => Promise<void>): void {
    this.jobs.set(job.run.id, job);
    this.chain = this.chain
      .then(async () => {
        job.abort.signal.throwIfAborted();
        job.run.status = 'running';
        await work();
      })
      .catch((error: unknown) => {
        if (job.abort.signal.aborted) {
          const gate = GATES.find((g) => job.run.gates[g].status !== 'passed') ?? 'plan';
          job.run.gates[gate] = { ...job.run.gates[gate], status: 'failed', reasons: ['Stopped by hand.'], endedAt: new Date().toISOString() };
          job.run.status = 'stopped';
          job.run.finishedAt = new Date().toISOString();
        } else if (job.run.status === 'running') {
          console.error(`Run ${job.run.id}:`, error);
          job.run.status = 'failed';
          job.run.finishedAt = new Date().toISOString();
        }
      })
      .then(() => this.deps.store.saveRun(job.run))
      .catch((error: unknown) => console.error(`Run ${job.run.id} could not be saved:`, error))
      .finally(() => {
        this.jobs.delete(job.run.id);
      });
  }

  private log(run: Run, gate: GateId, text: string): void {
    // Terminal colour codes are dropped. Very long lines are cut.
    const clean = text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').slice(0, 600);
    run.logs.push({ gate, at: new Date().toISOString(), text: clean });
    if (run.logs.length > MAX_LOG_LINES) run.logs.splice(0, run.logs.length - MAX_LOG_LINES);
  }

  private close(run: Run, gate: GateId, status: 'held' | 'failed', reasons: string[]): void {
    const now = new Date().toISOString();
    run.gates[gate] = { ...run.gates[gate], status, reasons, endedAt: now };
    run.status = status;
    run.finishedAt = now;
  }

  private async gate(job: Job, id: GateId, work: (progress: (share: number) => void) => Promise<void>): Promise<void> {
    const { run, abort } = job;
    abort.signal.throwIfAborted();
    run.gates[id] = { status: 'running', progress: 0, reasons: [], startedAt: new Date().toISOString() };
    await this.deps.store.saveRun(run);
    try {
      await work((share) => {
        run.gates[id].progress = Math.max(run.gates[id].progress, Math.min(0.99, share));
      });
      run.gates[id] = { ...run.gates[id], status: 'passed', progress: 1, endedAt: new Date().toISOString() };
      await this.deps.store.saveRun(run);
    } catch (error) {
      if (!abort.signal.aborted) {
        if (error instanceof Held) this.close(run, id, 'held', error.reasons);
        else {
          const message = error instanceof Error ? error.message : String(error);
          this.log(run, id, message);
          this.close(run, id, 'failed', [message]);
        }
      }
      throw error;
    }
  }

  private async runFromStart(job: Job, request: RunRequest): Promise<void> {
    const { run, abort } = job;
    const { signal } = abort;
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'autodeploy-'));
    const dir = path.join(work, 'repo');
    const say = (gate: GateId) => (line: string) => this.log(run, gate, line);
    try {
      let dockerfilePath = path.join(dir, 'Dockerfile');
      await this.gate(job, 'plan', async (progress) => {
        const source = await (this.deps.fetchRepo ?? checkout)(request.repo.url, request.ref, dir, { signal, onLine: say('plan') });
        run.commit = source.commit;
        run.subject = source.subject;
        progress(0.6);
        const plan = await makePlan(dir, request, this.deps.config.model);
        if (plan.write) {
          // Kept outside the checkout, so a link in the repository cannot redirect the write.
          dockerfilePath = path.join(work, 'Dockerfile');
          await fs.writeFile(dockerfilePath, plan.write);
        }
        run.evidence.plan = plan.evidence;
        this.log(run, 'plan', `${plan.evidence.stack}, port ${plan.evidence.port}, commit ${source.commit.slice(0, 12)}`);
      });
      const { port, healthPath } = run.evidence.plan!;

      await this.gate(job, 'build', async (progress) => {
        const measure = buildProgress();
        const image = await buildImage(run.id, dir, dockerfilePath, {
          signal,
          onLine: (line) => {
            this.log(run, 'build', line);
            progress(measure(line));
          },
        });
        run.evidence.build = { imageDigest: image.digest, imageRef: image.ref, sizeBytes: image.sizeBytes };
      });

      await this.gate(job, 'smoke', async (progress) => {
        try {
          const stack = await startStack(run.id, 'smoke', port, run.database, signal);
          const checks = await smokeTest(run.id, stack.address, healthPath, { signal, onProgress: progress, timeoutMs: this.deps.smokeTimeoutMs });
          run.evidence.smoke = { checks };
          const verdict = checkSmoke(checks);
          if (!verdict.pass) throw new Held(verdict.reasons);
        } finally {
          // Also after a crash: what the app wrote last is the reason people look for.
          for (const line of await containerLogs(run.id, 'smoke').catch(() => [])) this.log(run, 'smoke', line);
          await stopStack(run.id, 'smoke');
        }
      });
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }

    await this.gate(job, 'inventory', async () => {
      const file = this.evidenceFile(run.id, 'sbom.spdx.json');
      run.evidence.inventory = await takeInventory(imageRef(run.id), file, { signal, onLine: say('inventory') });
      const verdict = checkInventory(run.evidence.inventory, await this.deps.store.getPolicy());
      if (!verdict.pass) throw new Held(verdict.reasons);
    });
    await this.runAfterInventory(job, 'inventory');
  }

  private async runAfterInventory(job: Job, passed: 'inventory' | 'vulnerabilities'): Promise<void> {
    const { run, abort } = job;
    const { signal } = abort;
    if (passed === 'inventory') {
      await this.gate(job, 'vulnerabilities', async (progress) => {
        const exploited = await (this.deps.fetchExploited ?? exploitedList)();
        if (!exploited) this.log(run, 'vulnerabilities', 'The known exploited list could not be reached. The record will say so.');
        progress(0.1);
        run.evidence.vulnerabilities = await scanImage(imageRef(run.id), this.evidenceFile(run.id, 'trivy.json'), exploited, {
          signal,
          onLine: (line) => this.log(run, 'vulnerabilities', line),
        });
        const verdict = checkVulnerabilities(run.evidence.vulnerabilities, await this.deps.store.getPolicy(), run.exceptions, new Date());
        if (!verdict.pass) throw new Held(verdict.reasons);
      });
    }
    await this.gate(job, 'preview', async (progress) => {
      const plan = run.evidence.plan!;
      try {
        const stack = await startStack(run.id, 'preview', plan.port, run.database, signal);
        // An address that does not answer yet is not a preview.
        if (!(await untilItAnswers(`autodeploy-${run.id}-preview`, stack.address, plan.healthPath, { signal, timeoutMs: this.deps.smokeTimeoutMs, onProgress: progress }))) {
          for (const line of await containerLogs(run.id, 'preview')) this.log(run, 'preview', line);
          throw new Error('The preview started but never answered.');
        }
        if (this.deps.prove) {
          const proof = await this.deps.prove(stack.address);
          await stopStack(run.id, 'preview');
          run.evidence.preview = { url: null, expiresAt: proof.takenAt, stoppedAt: proof.takenAt, proof };
          this.log(run, 'preview', `Preview answered ${proof.status} on ${proof.path} in ${proof.ms} ms, and was taken down`);
          return;
        }
        const url = new URL(`http://${stack.address}`);
        url.hostname = this.deps.config.previewHost;
        run.evidence.preview = {
          url: url.origin,
          expiresAt: new Date(Date.now() + run.previewHours * 3_600_000).toISOString(),
        };
        this.log(run, 'preview', `Preview is up at ${url.origin}`);
      } catch (error) {
        await stopStack(run.id, 'preview');
        throw error;
      }
    });
    const { signer } = this.deps;
    if (!signer) return;
    const policy = await this.deps.store.getPolicy();
    try {
      const record = buildRecord(run, policy, new Date());
      await this.deps.store.saveRecord(run.id, signer.sign(record));
      run.policy = policy;
      run.status = 'released';
      run.finishedAt = record.releasedAt;
    } catch (error) {
      // For example a stricter policy saved a moment ago. Without a record there is no release, so nothing stays up.
      await stopStack(run.id, 'preview');
      delete run.evidence.preview;
      this.close(run, 'preview', 'failed', [error instanceof Error ? error.message : String(error)]);
      throw error;
    }
  }

  evidenceFile(runId: string, name: 'sbom.spdx.json' | 'trivy.json'): string {
    return path.join(this.deps.config.dataDir, 'evidence', runId, name);
  }
}
