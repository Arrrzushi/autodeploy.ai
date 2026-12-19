import type { ExceptionDraft } from '../../../shared/policy.ts';
import type { HostedStatus, RunChanges } from '../../../shared/hosted.ts';
import { GATES, type LogLine, type Policy, type Run, type SignedRecord } from '../../../shared/types.ts';

export interface ServerStatus {
  /** Null when the gates run on another machine. */
  tools: Record<'git' | 'docker' | 'syft' | 'trivy', string | null> | null;
  database: 'postgresql' | 'files';
  tokenRequired: boolean;
  key: { id: string; publicKey: string };
  /** Only from a hosted site, where the gates run in GitHub Actions. */
  hosted?: HostedStatus;
}

export interface NewRun {
  repoUrl: string;
  ref: string;
  port: string;
  healthPath: string;
  previewHours: string;
  database: boolean;
}

/** An answer from the server that is not a success. `fields` names the inputs to fix. */
export class ApiError extends Error {
  readonly status: number;
  readonly fields: Record<string, string>;
  constructor(status: number, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.fields = fields;
  }
}

export class Api {
  readonly base: string;
  private readonly token: string;

  constructor(base: string, token: string) {
    this.base = base.replace(/\/+$/, '');
    this.token = token;
  }

  protected async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let response: Response;
    try {
      response = await fetch(this.base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(20_000),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ApiError(0, this.base ? `No answer from ${this.base}. Check that the server is running.` : 'No answer from this site. Try again in a moment.');
    }
    const data = (await response.json().catch(() => null)) as (T & { error?: string; fields?: Record<string, string> }) | null;
    if (!response.ok || data === null) {
      throw new ApiError(response.status, data?.error ?? 'The server gave an answer this page cannot read.', data?.fields);
    }
    return data;
  }

  status = () => this.call<ServerStatus>('GET', '/api/status', undefined, AbortSignal.timeout(6000));
  // The page searches the full list itself, so the query is not used here.
  runs: (query?: string) => Promise<Run[]> = () => this.call<Run[]>('GET', '/api/runs');
  runsForPolicy: () => Promise<Run[]> = () => this.runs();
  run: (id: string) => Promise<Run> = (id) => this.call<Run>('GET', `/api/runs/${encodeURIComponent(id)}`);
  start = (request: NewRun) => this.call<Run>('POST', '/api/runs', request);
  stop = (id: string) => this.call<Run>('POST', `/api/runs/${encodeURIComponent(id)}/stop`);
  recheck = (id: string) => this.call<Run>('POST', `/api/runs/${encodeURIComponent(id)}/recheck`);
  addException = (id: string, draft: ExceptionDraft) => this.call<Run>('POST', `/api/runs/${encodeURIComponent(id)}/exceptions`, draft);
  policy = () => this.call<Policy>('GET', '/api/policy');
  savePolicy = (policy: Policy) => this.call<Policy>('PUT', '/api/policy', policy);
  record = (id: string) => this.call<SignedRecord>('GET', `/api/runs/${encodeURIComponent(id)}/record`);
  sbom = (id: string) => this.call<unknown>('GET', `/api/runs/${encodeURIComponent(id)}/sbom`);
}

/**
 * A hosted site. It searches in its database and sends only what changed in a
 * run, because both its functions and its database have small free limits.
 */
export class HostedApi extends Api {
  private readonly known = new Map<string, { version: number; seq: number; run: Run; logs: LogLine[] }>();

  startSample = (sample: string) => this.call<Run>('POST', '/api/runs', { sample });
  screenshot = (id: string) => `${this.base}/api/runs/${encodeURIComponent(id)}/screenshot`;
  override runs = (query = '') => this.call<Run[]>('GET', `/api/runs${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''}`);
  override runsForPolicy = () => this.call<Run[]>('GET', '/api/runs/for-policy');
  override run = async (id: string): Promise<Run> => {
    const before = this.known.get(id);
    const change = await this.call<RunChanges>('GET', `/api/runs/${encodeURIComponent(id)}/changes?version=${before?.version ?? ''}&after=${before?.seq ?? 0}`);
    const run = change.run ?? before?.run;
    if (!run) throw new ApiError(0, 'The answer was not complete. Try again.');
    const logs = change.logs.length > 0 ? [...(before?.logs ?? []), ...change.logs] : (before?.logs ?? []);
    this.known.set(id, { version: change.version, seq: change.seq, run, logs });
    const moving = GATES.find((g) => run.gates[g].status === 'running');
    const gates = moving && change.progress !== null ? { ...run.gates, [moving]: { ...run.gates[moving], progress: change.progress } } : run.gates;
    return { ...run, gates, logs };
  };
}
