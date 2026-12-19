import { REPORT_LIMITS, type Report } from '../../../shared/hosted.ts';
import { GATES, type LogLine, type Run } from '../../../shared/types.ts';

/** The API has ended the run, for example because the owner stopped it. */
export class RunOver extends Error {}

type Message = Omit<Report, 'seq'>;

const HEAD = 80;
/** Lines kept back, so the end of a long log, which is where the reason is, always fits. */
const RESERVE = 400;

/**
 * Follows a run on this machine and tells the API about it, one numbered message
 * at a time. A message is sent again after a fault in between. The number lets
 * the API see a repeat for what it is.
 */
export class Reporter {
  private readonly url: string;
  private readonly token: string;
  private readonly wait: (attempt: number) => Promise<void>;
  private readonly sent = new WeakSet<LogLine>();
  private queue: Promise<void> = Promise.resolve();
  private seq = 0;
  private step = 0;
  private announced = false;
  private lines = 0;
  private over = false;
  private pending = 0;
  screenshot: Buffer | null = null;

  constructor(url: string, token: string, wait = (attempt: number) => new Promise<void>((r) => setTimeout(r, 1000 * 2 ** attempt))) {
    this.url = url;
    this.token = token;
    this.wait = wait;
  }

  get ended(): boolean {
    return this.over || this.step === GATES.length;
  }

  private async post(message: Message): Promise<void> {
    const report: Report = { seq: this.seq + 1, ...message };
    const body = JSON.stringify(report);
    if (body.length > REPORT_LIMITS.bodyBytes) throw new Error('The evidence of this gate is larger than the hosted mode accepts.');
    for (let attempt = 0; ; attempt++) {
      let response: Response | null = null;
      try {
        response = await fetch(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        });
        await response.body?.cancel();
      } catch {
        // No answer. The same message goes out again below.
      }
      if (response?.ok) {
        this.seq = report.seq;
        return;
      }
      if (response && [401, 404, 409, 410].includes(response.status)) {
        this.over = true;
        throw new RunOver(`The API ended this run (${response.status}).`);
      }
      if (response && response.status < 500 && response.status !== 429) throw new Error(`The API refused the evidence (${response.status}).`);
      if (attempt >= 4) {
        this.over = true;
        throw new RunOver('The API could not be reached.');
      }
      await this.wait(attempt);
    }
  }

  /** New lines of one gate. A burst keeps its start and its end and says what was left out. */
  private take(run: Run, gate: LogLine['gate'], closing: boolean): string[] {
    const fresh = run.logs.filter((l) => l.gate === gate && !this.sent.has(l));
    for (const l of fresh) this.sent.add(l);
    const room = Math.min(REPORT_LIMITS.logLines, REPORT_LIMITS.logLinesPerRun - (closing ? 0 : RESERVE) - this.lines);
    let out = fresh.map((l) => l.text);
    if (out.length > room) {
      if (room < 3) return [];
      const head = Math.min(HEAD, Math.floor(room / 2));
      const tail = room - head - 1;
      out = [...out.slice(0, head), `(${out.length - head - tail} lines left out)`, ...out.slice(-tail)];
    }
    this.lines += out.length;
    return out;
  }

  /** Sends whatever has changed. Calls wait for each other, so messages stay in order. */
  update(run: Run): Promise<void> {
    this.pending += 1;
    const next = this.queue.then(() => this.flush(run)).finally(() => {
      this.pending -= 1;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Called on a timer. Skipped while something else is being sent. */
  beat(run: Run): Promise<void> {
    return this.pending > 0 || this.ended ? Promise.resolve() : this.update(run);
  }

  private async flush(run: Run): Promise<void> {
    while (!this.ended) {
      const gate = GATES[this.step]!;
      const state = run.gates[gate];
      if (state.status === 'waiting') return;
      const about = gate === 'plan' && run.commit ? { commit: run.commit, subject: run.subject ?? '' } : {};
      if (state.status === 'running') {
        await this.post({ gate, state: 'running', progress: state.progress, logs: this.take(run, gate, false), ...about });
        this.announced = true;
        return;
      }
      if (!this.announced) {
        await this.post({ gate, state: 'running', ...about });
        this.announced = true;
      }
      const logs = this.take(run, gate, true);
      if (state.status === 'failed') {
        await this.fail(state.reasons[0] ?? 'This gate failed.', logs);
        return;
      }
      const evidence = run.evidence[gate];
      const picture = gate === 'preview' && this.screenshot ? { screenshot: this.screenshot.toString('base64') } : {};
      try {
        await this.post({ gate, state: 'finished', last: state.status === 'held', evidence, logs, ...picture, ...about });
      } catch (error) {
        if (error instanceof RunOver) throw error;
        await this.fail(error instanceof Error ? error.message : 'The evidence could not be sent.', []);
        throw error;
      }
      this.step += 1;
      this.announced = false;
      if (state.status === 'held') this.over = true;
    }
  }

  private async fail(reason: string, logs: string[]): Promise<void> {
    const gate = GATES[this.step]!;
    await this.post({ gate, state: 'failed', reason: reason.slice(0, 600), logs });
    this.over = true;
  }

  /** For a fault outside any gate. */
  giveUp(reason: string): Promise<void> {
    const next = this.queue.then(() => (this.ended ? undefined : this.fail(reason, [])));
    this.queue = next.catch(() => undefined);
    return next;
  }
}
