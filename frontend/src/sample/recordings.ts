import type { Component, Finding, GateId, LogLine, PlanEvidence, SmokeCheck } from '../../../shared/types.ts';
import inventories from './inventories.json' with { type: 'json' };

/*
 * The sample runs. What is real: the component lists (resolved from npm lock
 * files and the Alpine 3.22 package index) and the findings (looked up on
 * OSV.dev on 18 December 2026). What is written by hand: the app itself, the
 * logs, the timings, the commits and the image digests, because no container is
 * built in a browser. The screens say so.
 */

export interface Recording {
  id: string;
  ref: string;
  commit: string;
  subject: string;
  createdAt: string;
  /** Recorded length of each gate in seconds. */
  seconds: Record<GateId, number>;
  plan: PlanEvidence;
  image: { digest: string; sizeBytes: number };
  checks: SmokeCheck[];
  components: Component[];
  findings: Finding[];
  logs: Record<GateId, string[]>;
}

const data = inventories as unknown as Record<'a' | 'b' | 'c', { components: Component[]; findings: Finding[] }>;

const plan: PlanEvidence = {
  stack: 'Express',
  source: 'template',
  port: 3000,
  healthPath: '/health',
  facts: [
    { label: 'Stack', value: 'Express' },
    { label: 'Dockerfile', value: 'Written from a template' },
    { label: 'Listens on', value: '3000' },
    { label: 'Health path', value: '/health' },
    { label: 'Runs as root', value: 'No' },
  ],
  dockerfile: [
    { code: 'FROM node:24-alpine AS base', reason: 'Alpine keeps the inventory short: fewer packages, fewer findings.' },
    { code: 'WORKDIR /app', reason: '' },
    { code: 'COPY package.json package-lock.json ./', reason: 'Copied first, so dependencies are cached until they change.' },
    { code: 'FROM base AS deps', reason: '' },
    { code: 'RUN npm ci --omit=dev', reason: 'Installs exactly what the lock file says, without development tools.' },
    { code: 'FROM node:24-alpine', reason: '' },
    { code: 'WORKDIR /app', reason: '' },
    { code: 'ENV NODE_ENV=production PORT=3000', reason: '' },
    { code: 'COPY --from=deps /app/node_modules ./node_modules', reason: '' },
    { code: 'COPY . .', reason: '' },
    { code: 'USER node', reason: 'A break-in does not start with root.' },
    { code: 'EXPOSE 3000', reason: '' },
    {
      code: 'HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO /dev/null http://127.0.0.1:3000/health || exit 1',
      reason: 'Docker can tell a hung process from a working one.',
    },
    { code: 'CMD ["npm","start"]', reason: 'Runs directly, without a shell, so stop signals arrive.' },
  ],
};

interface Seed {
  id: string;
  subject: string;
  commit: string;
  createdAt: string;
  digest: string;
  sizeBytes: number;
  inventory: 'a' | 'b' | 'c';
  healthy?: boolean;
}

function record(seed: Seed): Recording {
  const { components, findings } = data[seed.inventory];
  const packages = components.filter((c) => c.type === 'npm').length;
  const healthy = seed.healthy ?? true;
  const short = seed.commit.slice(0, 7);
  return {
    id: seed.id,
    ref: 'main',
    commit: seed.commit,
    subject: seed.subject,
    createdAt: seed.createdAt,
    seconds: { plan: 4, build: 47, smoke: healthy ? 6 : 11, inventory: 9, vulnerabilities: 14, preview: 5 },
    plan,
    image: { digest: `sha256:${seed.digest}`, sizeBytes: seed.sizeBytes },
    checks: [
      { name: 'GET /health', expected: '200 to 299', actual: healthy ? '200' : '503', ok: healthy, ms: healthy ? 6 : 11 },
      { name: 'GET /', expected: 'below 500', actual: '200', ok: true, ms: 9 },
      { name: 'Container stays up', expected: 'running', actual: 'running', ok: true, ms: null },
    ],
    components,
    findings,
    logs: {
      plan: [
        `From sample://tidetable`,
        ` * branch            main       -> FETCH_HEAD`,
        `HEAD is now at ${short} ${seed.subject}`,
        `Express, port 3000, commit ${seed.commit.slice(0, 12)}`,
      ],
      build: [
        '#1 [internal] load build definition from Dockerfile',
        '#1 DONE 0.0s',
        '#2 [internal] load metadata for docker.io/library/node:24-alpine',
        '#2 DONE 1.1s',
        '#4 [base 1/3] FROM docker.io/library/node:24-alpine',
        '#4 CACHED',
        '#5 [internal] load build context',
        '#5 transferring context: 41.22kB 0.0s done',
        '#6 [base 2/3] WORKDIR /app',
        '#6 DONE 0.1s',
        '#7 [base 3/3] COPY package.json package-lock.json ./',
        '#7 DONE 0.1s',
        '#8 [deps 1/1] RUN npm ci --omit=dev',
        `#8 9.418 added ${packages} packages in 9s`,
        '#8 DONE 9.8s',
        '#9 [stage-2 3/4] COPY --from=deps /app/node_modules ./node_modules',
        '#9 DONE 0.6s',
        '#10 [stage-2 4/4] COPY . .',
        '#10 DONE 0.1s',
        '#11 exporting to image',
        '#11 exporting layers 1.3s done',
        `#11 writing image sha256:${seed.digest.slice(0, 24)} done`,
        '#11 DONE 1.4s',
      ],
      smoke: [
        '> tidetable start',
        '> node server.js',
        'tidetable listening on 3000',
        ...(healthy ? ['GET /health 200 6 ms', 'GET / 200 9 ms'] : ['Error: connect ECONNREFUSED 127.0.0.1:5432', 'GET /health 503 11 ms', 'GET / 200 9 ms']),
      ],
      inventory: [
        'Loaded image',
        'Parsed image',
        `Cataloged contents: ${components.length} packages`,
        `  npm ${packages}, apk ${components.filter((c) => c.type === 'apk').length}, binary 1`,
      ],
      vulnerabilities: [
        'INFO [vuln] Vulnerability scanning is enabled',
        'INFO Detected OS family="alpine" version="3.22.8"',
        'INFO [alpine] Detecting vulnerabilities... os_version="3.22" pkg_num=18',
        'INFO Number of language-specific files num=1',
        'INFO [node-pkg] Detecting vulnerabilities...',
        `${findings.length} findings in 2 targets`,
      ],
      preview: ['Network autodeploy-preview created', 'Container started', 'Port 3000 published on this machine only'],
    },
  };
}

export const SAMPLE_REPO = { name: 'tidetable', url: 'sample://tidetable' };

/** Newest first, like the runs page. */
export const RECORDINGS: readonly Recording[] = [
  record({
    id: 'sampleclean1',
    subject: 'Drop lodash, update morgan',
    commit: 'c41f7a0e9d2b86351fae07c9e4d85b12a6f3907d',
    createdAt: '2026-12-18T04:41:00.000Z',
    digest: '7b1e94c0f3a25d68e90b47fa61c83d520e7ab96f14d05c38b2f96ae71d4c8053',
    sizeBytes: 171_204_608,
    inventory: 'c',
  }),
  record({
    id: 'sampleawait1',
    subject: 'Update minimist and Express',
    commit: '5e09b3d7c18f42a6907de35bb4f1c260d98a7e43',
    createdAt: '2026-12-17T09:15:00.000Z',
    digest: 'e2850d7f9bc14a63718fd0c5a94be63217f8d0a5c6b39e41072dfa8856c1b39e',
    sizeBytes: 172_883_968,
    inventory: 'b',
  }),
  record({
    id: 'samplesmoke1',
    subject: 'Read stations from Postgres',
    commit: '90ad2c6e5f7b13840ce9d6a1f52b7088e34cd1fa',
    createdAt: '2026-12-16T12:32:00.000Z',
    digest: '41c7f0a98e3bd25671fa0cde839b4625d17ae4f0937c58b2e6d10fa97c35b864',
    sizeBytes: 172_711_936,
    inventory: 'b',
    healthy: false,
  }),
  record({
    id: 'samplecrit01',
    subject: 'Add the tide table endpoint',
    commit: '2fb860d4ea97c35b1d08f64e7ac92530be71d6c8',
    createdAt: '2026-12-15T06:04:00.000Z',
    digest: '0c95ab7e34f1d86250b7ec49a3d1f8671e02c5bd9486fa73d05e1b29c7a4f386',
    sizeBytes: 174_456_832,
    inventory: 'a',
  }),
];

/** The run on the front page: one high finding, waiting for a decision. */
export const FRONT_PAGE_RUN = RECORDINGS[1]!;

export const toLogLines = (rec: Recording, gate: GateId, share: number, startedAt: number): LogLine[] => {
  const all = rec.logs[gate];
  const span = rec.seconds[gate] * 1000;
  return all.slice(0, Math.ceil(all.length * share)).map((text, i) => ({
    gate,
    text,
    at: new Date(startedAt + (span * (i + 1)) / (all.length + 1)).toISOString(),
  }));
};
