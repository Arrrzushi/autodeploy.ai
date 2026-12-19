import { randomUUID } from 'node:crypto';
import { REPORT_LIMITS, SAMPLE_REPOS, type Claim, type HostedStatus, type RunChanges, type SampleRepo } from '../../../shared/hosted.ts';
import { checkExceptionDraft, DEFAULT_POLICY, makeException, type ExceptionDraft } from '../../../shared/policy.ts';
import { buildRecord } from '../../../shared/record.ts';
import { GATES, type LogLine, type Policy, type Run, type RunStatus } from '../../../shared/types.ts';
import type { RunRequest } from '../../../shared/validate.ts';
import { RequestError } from '../errors.ts';
import type { HostedJob, PrismaClient } from '../generated/prisma/client.ts';
import { newRun } from '../pipeline.ts';
import { exploitedList, type ExploitedList } from '../scan.ts';
import type { Signer } from '../signing.ts';
import { json, newRunId, storedPolicy } from '../store.ts';
import type { HostedConfig } from './config.ts';
import type { GitHub } from './github.ts';
import { hashToken, identityReader, newToken, sameText, type JobIdentity } from './identity.ts';
import { readEvidence, readReport, readScreenshot } from './report.ts';
import { settle } from './settle.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How long GitHub may take to hand us a machine. */
export const START_WITHIN = 10 * MINUTE;
/** From the claim to the last report. The workflow has a shorter limit of its own. */
export const FINISH_WITHIN = 30 * MINUTE;
/** The job reports every few seconds. This much silence means it is gone. */
export const SILENT_FOR = 3 * MINUTE;
const KEEP_RUNS = 200;
/** One number, so every server instance queues for the same lock while it counts. */
const START_LOCK = 4_812_077;

type Tx = Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>;
type JobRequest = Claim['request'];

export interface Caller {
  owner: boolean;
  visitor: string;
}

export interface HostedDeps {
  db: PrismaClient;
  config: HostedConfig;
  signer: Signer;
  github: Pick<GitHub, 'dispatch' | 'cancel' | 'resolve'>;
  /** Replaced in tests. */
  now?: () => Date;
  readIdentity?: (token: string) => Promise<JobIdentity>;
  fetchExploited?: () => Promise<ExploitedList | null>;
}

const notFound = () => new RequestError(404, 'There is no run with that id.');
const stored = (value: unknown) => value as Run;

export class Hosted {
  private readonly deps: HostedDeps;
  private readonly now: () => Date;
  private readonly readIdentity: (token: string) => Promise<JobIdentity>;

  constructor(deps: HostedDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
    this.readIdentity = deps.readIdentity ?? identityReader(deps.config);
  }

  async policy(tx: Tx = this.deps.db): Promise<Policy> {
    const row = await tx.policyVersion.findFirst({ orderBy: { id: 'desc' } });
    return row ? storedPolicy(row.data) : DEFAULT_POLICY;
  }

  async savePolicy(policy: Policy): Promise<void> {
    await this.deps.db.policyVersion.create({ data: { data: json(policy) } });
  }

  async status(owner: boolean): Promise<HostedStatus> {
    const { limits } = this.deps.config;
    const day = new Date(this.now().getTime() - 24 * HOUR);
    const [used, ...recent] = await Promise.all([
      this.deps.db.hostedJob.count({ where: { createdAt: { gt: day } } }),
      ...SAMPLE_REPOS.map((s) => this.recentSample(this.deps.db, s)),
    ]);
    return {
      owner,
      samples: SAMPLE_REPOS.map((s, i) => ({ ...s, recent: recent[i] ?? null })),
      limits: { perVisitor: limits.perVisitor, perDay: limits.perDay, active: limits.active, reuseHours: limits.reuseHours },
      left: Math.max(0, limits.perDay - used),
    };
  }

  /** The newest run of a sample that is moving, or that got as far as a verdict a short while ago. */
  private async recentSample(tx: Tx, sample: SampleRepo): Promise<{ id: string; createdAt: string; status: RunStatus } | null> {
    const since = new Date(this.now().getTime() - this.deps.config.limits.reuseHours * HOUR);
    const job = await tx.hostedJob.findFirst({
      where: {
        sample: sample.id,
        OR: [{ endedAt: null }, { createdAt: { gt: since }, run: { status: { in: ['released', 'held'] } } }],
      },
      orderBy: { createdAt: 'desc' },
      select: { runId: true, createdAt: true, run: { select: { status: true } } },
    });
    return job ? { id: job.runId, createdAt: job.createdAt.toISOString(), status: job.run.status as RunStatus } : null;
  }

  async startSample(id: string, caller: Caller): Promise<{ run: Run; reused: boolean }> {
    const sample = SAMPLE_REPOS.find((s) => s.id === id);
    if (!sample) throw new RequestError(400, 'Choose one of the listed repositories.');
    const [owner = '', name = ''] = sample.name.split('/');
    const request: RunRequest = { repo: { url: sample.repoUrl, owner, name }, ref: sample.commit, port: null, healthPath: null, previewHours: 1, database: false };
    return this.start(request, sample.commit, sample, caller);
  }

  /** Any public repository. Only for the owner, which is why it asks for a caller. */
  async startAny(request: RunRequest, caller: Caller): Promise<{ run: Run; reused: boolean }> {
    if (!caller.owner) throw new RequestError(403, 'Only the owner of this site can start a repository that is not on the list.');
    const commit = await this.deps.github.resolve(request, this.deps.config.limits.repoMegabytes);
    return this.start(request, commit, null, caller);
  }

  private async start(request: RunRequest, commit: string, sample: SampleRepo | null, caller: Caller): Promise<{ run: Run; reused: boolean }> {
    await this.sweep();
    const { limits, publicUrl } = this.deps.config;
    const now = this.now();
    const visitor = caller.owner ? 'owner' : caller.visitor;
    const made = await this.deps.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${START_LOCK})`;
      if (sample && !caller.owner) {
        const recent = await this.recentSample(tx, sample);
        if (recent) return { run: stored((await tx.run.findUniqueOrThrow({ where: { id: recent.id } })).data), reused: true };
      }
      const day = new Date(now.getTime() - 24 * HOUR);
      const [active, today, mine] = await Promise.all([
        tx.hostedJob.count({ where: { endedAt: null } }),
        tx.hostedJob.count({ where: { createdAt: { gt: day } } }),
        tx.hostedJob.count({ where: { createdAt: { gt: day }, visitor } }),
      ]);
      if (!caller.owner && mine >= limits.perVisitor) {
        throw new RequestError(429, limits.perVisitor === 0 ? 'Only the owner of this site can start runs at the moment.' : `You have started ${mine} runs in the last 24 hours, which is the limit. You can still open every run.`);
      }
      if (today >= limits.perDay) throw new RequestError(429, 'This site has used up its runs for the last 24 hours. Try again tomorrow, or open an earlier run.');
      if (active >= limits.active) throw new RequestError(429, 'As many runs as this site allows are moving right now. Try again in a few minutes.');
      const run: Run = { ...newRun(newRunId(), request), createdAt: now.toISOString() };
      const asked: JobRequest = { repoUrl: request.repo.url, ref: commit, port: request.port, healthPath: request.healthPath, database: request.database };
      await tx.run.create({ data: { id: run.id, repoName: run.repoName, status: run.status, createdAt: now, data: json(run) } });
      await tx.hostedJob.create({
        data: { runId: run.id, visitor, sample: sample?.id ?? null, request: json(asked), createdAt: now, deadline: new Date(now.getTime() + START_WITHIN) },
      });
      return { run, reused: false };
    });
    if (made.reused) return made;
    try {
      const githubRunId = await this.deps.github.dispatch(made.run.id, publicUrl);
      // Only a job that can prove it is this one may claim the run.
      await this.deps.db.hostedJob.update({ where: { runId: made.run.id }, data: { githubRunId } });
    } catch (error) {
      console.error(`Run ${made.run.id} could not be started:`, error instanceof Error ? error.message : 'unknown');
      await this.close(made.run.id, 'failed', 'GitHub did not start a machine for this run.');
      throw new RequestError(502, 'GitHub did not start a machine for this run. Try again later.');
    }
    await this.purge();
    return made;
  }

  /** Exchanges the identity of the job for a token that works for this one run, once. */
  async claim(runId: string, identityToken: string): Promise<Claim> {
    const { githubRunId, source } = await this.readIdentity(identityToken);
    const now = this.now();
    const token = newToken();
    return this.deps.db.$transaction(async (tx) => {
      const job = await this.lock(tx, runId);
      if (job.githubRunId !== githubRunId) throw new RequestError(403, 'This run belongs to another job.');
      if (job.claimedAt || job.endedAt || job.deadline <= now) throw new RequestError(409, 'This run has already been claimed, or it is over.');
      const deadline = new Date(now.getTime() + FINISH_WITHIN);
      await tx.hostedJob.update({ where: { runId }, data: { tokenHash: hashToken(token), claimedAt: now, seenAt: now, deadline } });
      const run = await this.load(tx, runId);
      run.status = 'running';
      run.runner = source;
      await this.save(tx, run);
      return { token, expiresAt: deadline.toISOString(), request: job.request as unknown as JobRequest };
    });
  }

  /** Cheap check before a body is read. The answer is checked again inside the transaction. */
  async mayReport(runId: string, token: string): Promise<void> {
    const job = await this.deps.db.hostedJob.findUnique({ where: { runId }, select: { tokenHash: true, endedAt: true, deadline: true } });
    this.checkToken(job, token);
  }

  private checkToken(job: Pick<HostedJob, 'tokenHash' | 'endedAt' | 'deadline'> | null, token: string): void {
    if (!job?.tokenHash || !sameText(job.tokenHash, hashToken(token))) throw new RequestError(401, 'This token is not valid for this run.');
    if (job.endedAt || job.deadline <= this.now()) throw new RequestError(410, 'This run is over. Its token no longer works.');
  }

  async report(runId: string, token: string, body: unknown): Promise<{ seq: number }> {
    const report = readReport(body);
    // Asked before the transaction, so a slow answer holds no lock.
    const exploited = report.gate === 'vulnerabilities' && report.state === 'finished' ? await (this.deps.fetchExploited ?? exploitedList)() : null;
    return this.deps.db.$transaction(
      async (tx) => {
        const job = await this.lock(tx, runId);
        this.checkToken(job, token);
        if (report.seq === job.seq) return { seq: job.seq };
        if (report.seq !== job.seq + 1) throw new RequestError(409, 'The reports are out of order.');
        if (GATES[job.step] !== report.gate) throw new RequestError(409, 'The report is about the wrong gate.');
        const now = this.now();
        const at = now.toISOString();
        const room = Math.max(0, REPORT_LIMITS.logLinesPerRun - job.logLines);
        const lines: LogLine[] = report.logs.slice(0, room).map((text) => ({ gate: report.gate, at, text }));
        if (lines.length > 0) await tx.hostedLog.create({ data: { runId, seq: report.seq, lines: json(lines) } });
        const seen = { seq: report.seq, seenAt: now, logLines: job.logLines + lines.length };

        if (report.state === 'running' && job.progress !== null && !report.last) {
          await tx.hostedJob.update({ where: { runId }, data: { ...seen, progress: Math.max(job.progress, Math.min(0.99, report.progress)) } });
          return { seq: report.seq };
        }

        const run = await this.load(tx, runId);
        const asked = job.request as unknown as JobRequest;
        const gate = run.gates[report.gate];
        gate.startedAt ??= at;
        let { step } = job;
        if (report.gate === 'plan' && report.commit !== undefined) {
          // We named the commit ourselves. Anything else is not the code that was asked for.
          if (report.commit !== asked.ref) throw new RequestError(422, 'The report was refused: it is about another commit.');
          run.commit = asked.ref;
          run.subject = report.subject?.trim() || null;
        }
        if (report.state === 'finished') {
          const screenshot = report.gate === 'preview' ? readScreenshot(report.screenshot) : null;
          const evidence = await readEvidence(report.gate, report.evidence, {
            runId,
            asked,
            healthPath: run.evidence.plan?.healthPath ?? '/',
            exploited,
            hasScreenshot: screenshot !== null,
            now,
          });
          Object.assign(run.evidence, evidence);
          if (screenshot) await tx.hostedScreenshot.create({ data: { runId, png: new Uint8Array(screenshot) } });
          gate.endedAt = at;
          step += 1;
        } else if (report.last) gate.endedAt = at;
        const ended = report.last || step === GATES.length;
        const failedReason = report.state === 'failed' ? (report.reason ?? 'The job did not say why.') : null;
        const policy = await this.policy(tx);
        if (settle(run, { step, failedReason, ended }, policy, now)) await this.release(tx, run, policy, now);
        await tx.hostedJob.update({
          where: { runId },
          data: { ...seen, step, failedReason, progress: report.state === 'running' ? report.progress : null, ...(ended ? { endedAt: now, tokenHash: null } : {}) },
        });
        await this.save(tx, run);
        return { seq: report.seq };
      },
      { timeout: 15_000 },
    );
  }

  /** The only place that signs. Every gate is open by our own reading of the evidence. */
  private async release(tx: Tx, run: Run, policy: Policy, now: Date): Promise<void> {
    const record = buildRecord(run, policy, now);
    await tx.record.create({ data: { runId: run.id, envelope: json(this.deps.signer.sign(record)) } });
    run.policy = policy;
    run.status = 'released';
    run.finishedAt = record.releasedAt;
  }

  async addException(runId: string, draft: ExceptionDraft): Promise<Run> {
    return this.judgeAgain(runId, (run, policy, now) => {
      if (run.gates.vulnerabilities.status !== 'held') throw new RequestError(409, 'This run is not held at the vulnerabilities gate.');
      const finding = run.evidence.vulnerabilities?.findings.find((f) => f.id === draft.vulnerability && f.package === draft.package);
      const errors = checkExceptionDraft(draft, finding, policy, now);
      if (Object.keys(errors).length > 0) throw new RequestError(400, 'The exception is not complete.', errors);
      run.exceptions = [
        ...run.exceptions.filter((e) => e.vulnerability !== draft.vulnerability || e.package !== draft.package),
        makeException(draft, randomUUID(), now),
      ];
    });
  }

  /** Reads the stored evidence again with the policy as it is now. Nothing is built again. */
  recheck(runId: string): Promise<Run> {
    return this.judgeAgain(runId, (run) => {
      if (run.gates.inventory.status !== 'held' && run.gates.vulnerabilities.status !== 'held') {
        throw new RequestError(409, 'Only the inventory and vulnerability gates can be checked again. Start a new run.');
      }
    });
  }

  private judgeAgain(runId: string, change: (run: Run, policy: Policy, now: Date) => void): Promise<Run> {
    return this.deps.db.$transaction(async (tx) => {
      const job = await this.lock(tx, runId);
      if (!job.endedAt) throw new RequestError(409, 'The job is still collecting evidence. Try again when it has finished.');
      const run = await this.load(tx, runId);
      if (run.status !== 'held') throw new RequestError(409, 'This run is not held.');
      const now = this.now();
      const policy = await this.policy(tx);
      change(run, policy, now);
      if (settle(run, { step: job.step, failedReason: job.failedReason, ended: true }, policy, now)) await this.release(tx, run, policy, now);
      await this.save(tx, run);
      return run;
    });
  }

  async stop(runId: string): Promise<Run> {
    const run = await this.close(runId, 'stopped', 'Stopped by hand.');
    if (!run) throw new RequestError(409, 'Nothing is running for this deploy.');
    return run;
  }

  /** Ends a run from this side and tells GitHub to stop its machine. Null when it had already ended. */
  private async close(runId: string, status: 'failed' | 'stopped', reason: string, stillStuck: (job: HostedJob) => boolean = () => true): Promise<Run | null> {
    const closed = await this.deps.db.$transaction(async (tx) => {
      const job = await this.lock(tx, runId);
      if (job.endedAt || !stillStuck(job)) return null;
      const now = this.now();
      const run = await this.load(tx, runId);
      settle(run, { step: job.step, failedReason: reason, ended: true }, await this.policy(tx), now);
      // A gate that is already held stays the answer. What is missing after it shows when someone opens it.
      if (status === 'stopped' || run.status !== 'held') run.status = status;
      run.finishedAt = now.toISOString();
      await tx.hostedJob.update({ where: { runId }, data: { endedAt: now, tokenHash: null, progress: null, failedReason: reason } });
      await this.save(tx, run);
      return { run, githubRunId: job.githubRunId };
    });
    if (closed?.githubRunId) await this.deps.github.cancel(closed.githubRunId);
    return closed?.run ?? null;
  }

  /** There is no timer on a serverless host, so every visit that matters looks for runs that got stuck. */
  async sweep(): Promise<number> {
    const now = this.now();
    const silent = new Date(now.getTime() - SILENT_FOR);
    const stuck = await this.deps.db.hostedJob.findMany({
      where: { endedAt: null, OR: [{ deadline: { lte: now } }, { seenAt: { lt: silent } }] },
      select: { runId: true },
      take: 10,
    });
    let closed = 0;
    for (const { runId } of stuck) {
      const isStuck = (job: HostedJob) => job.deadline <= now || (job.seenAt !== null && job.seenAt < silent);
      const job = await this.deps.db.hostedJob.findUnique({ where: { runId }, select: { claimedAt: true, deadline: true } });
      const reason = !job?.claimedAt
        ? 'GitHub did not give this run a machine in time.'
        : job.deadline <= now
          ? 'The run took longer than this site allows and was stopped.'
          : 'The job stopped reporting, so the run was closed.';
      if (await this.close(runId, 'failed', reason, isStuck)) closed += 1;
    }
    return closed;
  }

  /** Keeps the free database small. */
  private async purge(): Promise<void> {
    const old = await this.deps.db.run.findMany({ where: { job: { endedAt: { not: null } } }, orderBy: { createdAt: 'desc' }, skip: KEEP_RUNS, select: { id: true }, take: 50 });
    if (old.length === 0) return;
    const ids = old.map((r) => r.id);
    await this.deps.db.$transaction([
      this.deps.db.record.deleteMany({ where: { runId: { in: ids } } }),
      this.deps.db.run.deleteMany({ where: { id: { in: ids } } }),
    ]);
  }

  /** Only what the caller does not have yet. Logs come as their own rows, so a poll stays small. */
  async changes(runId: string, version: number, after: number): Promise<RunChanges> {
    const find = () => this.deps.db.hostedJob.findUnique({ where: { runId }, select: { version: true, seq: true, progress: true, endedAt: true, deadline: true, seenAt: true } });
    let job = await find();
    if (!job) throw notFound();
    if (!job.endedAt && (job.deadline <= this.now() || (job.seenAt && job.seenAt.getTime() < this.now().getTime() - SILENT_FOR))) {
      await this.sweep();
      job = (await find())!;
    }
    const [run, logs] = await Promise.all([
      job.version === version ? null : this.load(this.deps.db, runId),
      job.seq > after ? this.deps.db.hostedLog.findMany({ where: { runId, seq: { gt: after, lte: job.seq } }, orderBy: { seq: 'asc' } }) : [],
    ]);
    return { version: job.version, seq: job.seq, progress: job.progress, run, logs: logs.flatMap((l) => l.lines as unknown as LogLine[]) };
  }

  async get(runId: string): Promise<Run> {
    const { run, progress, logs } = await this.changes(runId, -1, 0);
    const moving = GATES.find((g) => run!.gates[g].status === 'running');
    if (moving && progress !== null) run!.gates[moving].progress = progress;
    return { ...run!, logs };
  }

  async screenshot(runId: string): Promise<Uint8Array> {
    const row = await this.deps.db.hostedScreenshot.findUnique({ where: { runId } });
    if (!row) throw new RequestError(404, 'There is no picture of this preview.');
    return row.png;
  }

  async record(runId: string): Promise<unknown> {
    const row = await this.deps.db.record.findUnique({ where: { runId } });
    if (!row) throw new RequestError(404, 'This run has no release record. Only a run that passed every gate gets one.');
    return row.envelope;
  }

  /**
   * The list, and the search through every inventory. The database does the
   * searching: sending each visitor every inventory would not fit the free limits.
   * The evidence in the answer holds only what matched.
   */
  async list(query: string): Promise<Run[]> {
    const q = clip(query);
    const cut = q.lastIndexOf('@');
    const name = cut > 0 ? q.slice(0, cut) : q;
    const version = cut > 0 ? q.slice(cut + 1) : '';
    if (q === '') {
      const rows = await this.deps.db.$queryRaw<{ run: Run }[]>`
        SELECT (data - 'evidence' - 'policy') || '{"evidence":{}}'::jsonb AS run FROM runs ORDER BY "createdAt" DESC LIMIT 100`;
      return rows.map((r) => r.run);
    }
    const rows = await this.deps.db.$queryRaw<{ run: Run; components: Run['evidence'] & object; findings: object[] }[]>`
      SELECT (r.data - 'evidence' - 'policy') || '{"evidence":{}}'::jsonb AS run,
             coalesce(c.hits, '[]'::jsonb) AS components,
             coalesce(f.hits, '[]'::jsonb) AS findings
      FROM (SELECT * FROM runs ORDER BY "createdAt" DESC LIMIT 100) r
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(v) AS hits FROM jsonb_array_elements(coalesce(r.data #> '{evidence,vulnerabilities,findings}', '[]'::jsonb)) v
        WHERE lower(v ->> 'id') = ${q}
      ) f ON true
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(v) AS hits FROM (
          SELECT v FROM jsonb_array_elements(coalesce(r.data #> '{evidence,inventory,components}', '[]'::jsonb)) v
          WHERE CASE WHEN ${version} <> '' THEN lower(v ->> 'name') = ${name} AND starts_with(lower(v ->> 'version'), ${version})
                     ELSE position(${name} IN lower(v ->> 'name')) > 0 END
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(f.hits, '[]'::jsonb)) x WHERE x ->> 'package' = v ->> 'name' AND x ->> 'installed' = v ->> 'version')
          ORDER BY (lower(v ->> 'name') = ${name}) DESC LIMIT 50
        ) matched(v)
      ) c ON true
      WHERE c.hits IS NOT NULL
         OR position(${q} IN lower(concat_ws(' ', r.data ->> 'repoName', r.data ->> 'subject', r.data ->> 'commit', r.data ->> 'ref', r.id))) > 0
      ORDER BY r."createdAt" DESC`;
    return rows.map(({ run, components, findings }) => ({
      ...run,
      evidence: {
        inventory: { components: components as never, tool: '', hash: '' },
        vulnerabilities: { findings: findings as never, tool: '', targets: 1, scannedAt: run.createdAt, exploitedListDate: null },
      },
    }));
  }

  /** The last runs with just enough evidence to try another policy on them. */
  async forPolicy(): Promise<Run[]> {
    const rows = await this.deps.db.$queryRaw<{ run: Run; components: never; findings: never }[]>`
      SELECT (r.data - 'evidence' - 'policy') || '{"evidence":{}}'::jsonb AS run,
        (SELECT jsonb_agg(jsonb_build_object('name', v ->> 'name', 'version', v ->> 'version', 'type', v ->> 'type', 'licence', v ->> 'licence', 'purl', null))
           FROM jsonb_array_elements(r.data #> '{evidence,inventory,components}') v) AS components,
        (SELECT jsonb_agg((v - 'url') || '{"title":"","url":null}'::jsonb) FROM jsonb_array_elements(r.data #> '{evidence,vulnerabilities,findings}') v) AS findings
      FROM (SELECT * FROM runs WHERE status IN ('released', 'held') AND data #> '{evidence,smoke}' IS NOT NULL ORDER BY "createdAt" DESC LIMIT 8) r
      ORDER BY r."createdAt" DESC`;
    return rows.map(({ run, components, findings }) => ({
      ...run,
      evidence: {
        smoke: { checks: [] },
        ...(components ? { inventory: { components, tool: '', hash: '' } } : {}),
        ...(run.gates.vulnerabilities.endedAt ? { vulnerabilities: { findings: findings ?? [], tool: '', targets: 1, scannedAt: run.gates.vulnerabilities.endedAt, exploitedListDate: null } } : {}),
      },
    }));
  }

  private async lock(tx: Tx, runId: string): Promise<HostedJob> {
    await tx.$queryRaw`SELECT 1 AS one FROM hosted_jobs WHERE "runId" = ${runId} FOR UPDATE`;
    const job = await tx.hostedJob.findUnique({ where: { runId } });
    if (!job) throw notFound();
    return job;
  }

  private async load(tx: Tx, runId: string): Promise<Run> {
    const row = await tx.run.findUnique({ where: { id: runId } });
    if (!row) throw notFound();
    return stored(row.data);
  }

  private async save(tx: Tx, run: Run): Promise<void> {
    await tx.run.update({ where: { id: run.id }, data: { status: run.status, data: json({ ...run, logs: [] }) } });
    await tx.hostedJob.update({ where: { runId: run.id }, data: { version: { increment: 1 } } });
  }
}

const clip = (query: string) => query.slice(0, 120).trim().toLowerCase();
