import type { ExceptionDraft } from '../../../shared/policy.ts';
import type { Policy, Run, SignedRecord } from '../../../shared/types.ts';

export interface ServerStatus {
  tools: Record<'git' | 'docker' | 'syft' | 'trivy', string | null>;
  database: 'postgresql' | 'files';
  tokenRequired: boolean;
  key: { id: string; publicKey: string };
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

  private async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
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
      throw new ApiError(0, `No answer from ${this.base}. Check that the server is running.`);
    }
    const data = (await response.json().catch(() => null)) as (T & { error?: string; fields?: Record<string, string> }) | null;
    if (!response.ok || data === null) {
      throw new ApiError(response.status, data?.error ?? 'The server gave an answer this page cannot read.', data?.fields);
    }
    return data;
  }

  status = () => this.call<ServerStatus>('GET', '/api/status', undefined, AbortSignal.timeout(6000));
  runs = () => this.call<Run[]>('GET', '/api/runs');
  run = (id: string) => this.call<Run>('GET', `/api/runs/${encodeURIComponent(id)}`);
  start = (request: NewRun) => this.call<Run>('POST', '/api/runs', request);
  stop = (id: string) => this.call<Run>('POST', `/api/runs/${encodeURIComponent(id)}/stop`);
  recheck = (id: string) => this.call<Run>('POST', `/api/runs/${encodeURIComponent(id)}/recheck`);
  addException = (id: string, draft: ExceptionDraft) => this.call<Run>('POST', `/api/runs/${encodeURIComponent(id)}/exceptions`, draft);
  policy = () => this.call<Policy>('GET', '/api/policy');
  savePolicy = (policy: Policy) => this.call<Policy>('PUT', '/api/policy', policy);
  record = (id: string) => this.call<SignedRecord>('GET', `/api/runs/${encodeURIComponent(id)}/record`);
  sbom = (id: string) => this.call<unknown>('GET', `/api/runs/${encodeURIComponent(id)}/sbom`);
}
