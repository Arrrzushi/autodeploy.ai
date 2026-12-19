import type { GateId, LogLine, Run, RunStatus } from './types.ts';

/*
 * The hosted mode: the page and the API run on a serverless host, and the gates
 * run in a GitHub Actions job. These are the parts that all three have to agree on.
 */

export interface SampleRepo {
  id: string;
  name: string;
  repoUrl: string;
  /** Pinned, so a change in that repository cannot change what we build. */
  commit: string;
  about: string;
}

/** The only repositories a visitor can start. They are the ones this project is tested with. */
export const SAMPLE_REPOS: readonly SampleRepo[] = [
  {
    id: 'express-yarn',
    name: 'render-examples/express-hello-world',
    repoUrl: 'https://github.com/render-examples/express-hello-world',
    commit: '039c34770852fb07cef7f9f0f8534c5de408b207',
    about: 'A small Express app without a Dockerfile.',
  },
  {
    id: 'express-npm',
    name: 'heroku/node-js-getting-started',
    repoUrl: 'https://github.com/heroku/node-js-getting-started',
    commit: '8225dc9aa2da5bf03c63b97bf7a05ca9ff3aeb37',
    about: 'An Express app with page templates.',
  },
  {
    id: 'fastapi',
    name: 'render-examples/fastapi',
    repoUrl: 'https://github.com/render-examples/fastapi',
    commit: 'f829276c68503f7afae195c3e3f778f085242cb0',
    about: 'A Python service built with FastAPI.',
  },
  {
    id: 'go',
    name: 'heroku/go-getting-started',
    repoUrl: 'https://github.com/heroku/go-getting-started',
    commit: '3a914bfe0d79451d4f7506ef041d3fe0a94fd97c',
    about: 'A Go web server that ships as one file.',
  },
  {
    id: 'own-dockerfile',
    name: 'docker/welcome-to-docker',
    repoUrl: 'https://github.com/docker/welcome-to-docker',
    commit: '68c1b9f87c41fb3fef2667e27149865c2f42d1eb',
    about: 'A React page that brings its own Dockerfile.',
  },
];

/** What GET /api/status adds in hosted mode. */
export interface HostedStatus {
  /** True when the request carried the owner's token. */
  owner: boolean;
  samples: (SampleRepo & { recent: { id: string; createdAt: string; status: RunStatus } | null })[];
  limits: { perVisitor: number; perDay: number; active: number; reuseHours: number };
  /** Runs that can still start today, for everyone together. */
  left: number;
}

/** Limits on one report from the job. The API enforces them, the job keeps to them. */
export const REPORT_LIMITS = {
  bodyBytes: 3 * 1024 * 1024,
  logLines: 300,
  logChars: 600,
  logLinesPerRun: 4000,
  components: 6000,
  findings: 4000,
  screenshotBytes: 700 * 1024,
} as const;

/** One message from the job. `seq` starts at 1 and goes up by one. */
export interface Report {
  seq: number;
  gate: GateId;
  /** finished: the job has the evidence. Whether the gate opens is decided by the API. */
  state: 'running' | 'finished' | 'failed';
  /** The job stops here and sends nothing after this. */
  last?: boolean;
  progress?: number;
  logs?: string[];
  reason?: string;
  commit?: string;
  subject?: string;
  evidence?: unknown;
  /** PNG as base64, with the preview gate only. */
  screenshot?: string;
}

/** What the job gets in exchange for its GitHub identity. */
export interface Claim {
  token: string;
  expiresAt: string;
  request: { repoUrl: string; ref: string; port: number | null; healthPath: string | null; database: boolean };
}

/** What changed in a run since the caller last asked. */
export interface RunChanges {
  version: number;
  seq: number;
  progress: number | null;
  /** Without logs. Null when nothing but logs and progress changed. */
  run: Run | null;
  logs: LogLine[];
}
