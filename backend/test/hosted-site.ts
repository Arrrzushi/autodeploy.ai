import { spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { exportJWK, SignJWT } from 'jose';
import { PrismaClient } from '../src/generated/prisma/client.ts';
import { createHostedApp } from '../src/hosted/app.ts';
import { readHostedConfig, type HostedConfig } from '../src/hosted/config.ts';
import { GitHub } from '../src/hosted/github.ts';
import { Hosted } from '../src/hosted/service.ts';
import { createSigner, newSigningKey } from '../src/signing.ts';

/*
 * The hosted mode with a real PostgreSQL and a stand-in for GitHub: its API, the
 * keys it signs job identities with, and a machine that runs the job. It does
 * not show that GitHub itself accepts the workflow.
 */

export const OWNER = 'owner-token-for-the-tests-only';
export const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const listen = (server: http.Server, port = 0) =>
  new Promise<string>((resolve) => server.listen(port, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const answer = (res: http.ServerResponse, status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

async function read(req: http.IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of req) text += String(chunk);
  return text;
}

export interface Dispatch {
  runId: string;
  api: string;
  githubRunId: number;
}

/** Plays GitHub. `repos` and `broken` change how it answers. */
export async function fakeGitHub(repository: string) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
  const state = {
    dispatches: [] as Dispatch[],
    cancelled: [] as string[],
    broken: false,
    onDispatch: null as ((d: Dispatch) => void) | null,
    repos: new Map<string, { private: boolean; visibility: string; size: number }>([['owner/repo', { private: false, visibility: 'public', size: 100 }]]),
    commit: 'd'.repeat(40),
  };
  let next = 9000;
  const server = http.createServer(async (req, res) => {
    const url = req.url ?? '';
    const body = await read(req);
    if (url === '/jwks') return answer(res, 200, { keys: [jwk] });
    const token = url.match(/^\/identity\/(\d+)\?.*audience=([^&]+)/);
    if (token) return answer(res, 200, { value: await identity({ run_id: token[1]! }, decodeURIComponent(token[2]!)) });
    if (req.headers.authorization !== 'Bearer dispatch-token') return answer(res, 401, {});
    if (state.broken) return answer(res, 503, {});
    if (url === `/repos/${repository}/actions/workflows/hosted-run.yml/dispatches` && req.method === 'POST') {
      const { ref, inputs } = JSON.parse(body) as { ref: string; inputs: { run_id: string; api_url: string } };
      if (ref !== 'main') return answer(res, 422, {});
      next += 1;
      const dispatch = { runId: inputs.run_id, api: inputs.api_url, githubRunId: next };
      state.dispatches.push(dispatch);
      answer(res, 200, { workflow_run_id: next, run_url: '', html_url: '' });
      state.onDispatch?.(dispatch);
      return undefined;
    }
    const cancel = url.match(/\/actions\/runs\/(\d+)\/cancel$/);
    if (cancel) {
      state.cancelled.push(cancel[1]!);
      return answer(res, 202, {});
    }
    const commit = url.match(/^\/repos\/([^/]+\/[^/]+)\/commits\/(.+)$/);
    if (commit) return commit[2] === 'missing' ? answer(res, 422, {}) : answer(res, 200, { sha: state.commit });
    const repo = state.repos.get(url.replace('/repos/', ''));
    return repo ? answer(res, 200, repo) : answer(res, 404, {});
  });
  const base = await listen(server);

  const claims = {
    repository,
    workflow_ref: `${repository}/.github/workflows/hosted-run.yml@refs/heads/main`,
    workflow_sha: 'e'.repeat(40),
    ref: 'refs/heads/main',
    event_name: 'workflow_dispatch',
    runner_environment: 'github-hosted',
    run_attempt: '1',
  };
  async function identity(extra: Record<string, string>, audience: string, options: { key?: Parameters<SignJWT['sign']>[0]; issuer?: string; issued?: number; kid?: string } = {}) {
    const issued = options.issued ?? Math.floor(Date.now() / 1000);
    return new SignJWT({ ...claims, ...extra })
      .setProtectedHeader({ alg: 'RS256', kid: options.kid ?? 'test' })
      .setIssuer(options.issuer ?? 'https://token.actions.githubusercontent.com')
      .setAudience(audience)
      .setIssuedAt(issued)
      .setExpirationTime(issued + 300)
      .sign(options.key ?? privateKey);
  }
  return { base, state, identity, close: () => server.close() };
}

export type FakeGitHub = Awaited<ReturnType<typeof fakeGitHub>>;

/** A new database on the given server, with every migration applied. */
export async function newDatabase(server: string) {
  const name = `autodeploy_test_${randomBytes(6).toString('hex')}`;
  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: server }) });
  await admin.$executeRawUnsafe(`CREATE DATABASE ${name}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  const migrate = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: path.join(import.meta.dirname, '..'),
    env: { ...process.env, DATABASE_URL: url.href, DATABASE_URL_UNPOOLED: '' },
    encoding: 'utf8',
  });
  if (migrate.status !== 0) throw new Error(migrate.stderr);
  return {
    url: url.href,
    async drop() {
      await admin.$executeRawUnsafe(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.$disconnect();
    },
  };
}

export interface SiteOptions {
  databaseUrl: string;
  github: FakeGitHub;
  limits?: Partial<HostedConfig['limits']>;
  signingKey?: string;
  port?: number;
  fetchExploited?: () => Promise<{ ids: ReadonlySet<string>; date: string } | null>;
}

/** One instance of the API with its own connections. Start several to play a serverless host. */
export async function startSite(options: SiteOptions) {
  const clock = { offset: 0 };
  let app: http.RequestListener = (_req, res) => void res.writeHead(503).end();
  const server = http.createServer((req, res) => app(req, res));
  const base = await listen(server, options.port);
  const read = readHostedConfig({
    DATABASE_URL: options.databaseUrl,
    AUTODEPLOY_TOKEN: OWNER,
    AUTODEPLOY_SIGNING_KEY: options.signingKey ?? newSigningKey(),
    HOSTED_GITHUB_TOKEN: 'dispatch-token',
    HOSTED_URL: base,
  });
  const config: HostedConfig = {
    ...read,
    github: { ...read.github, api: options.github.base },
    oidc: { ...read.oidc, jwks: `${options.github.base}/jwks` },
    limits: { ...read.limits, perVisitor: 50, perDay: 50, active: 10, ...options.limits },
    // So a test can say which visitor it is.
    trustVercelHeaders: true,
  };
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: options.databaseUrl, max: 5 }) });
  const signer = await createSigner(config.signingKey);
  const hosted = new Hosted({
    db,
    config,
    signer,
    github: new GitHub(config.github),
    now: () => new Date(Date.now() + clock.offset),
    fetchExploited: options.fetchExploited ?? (async () => ({ ids: new Set(), date: '2026-12-17' })),
  });
  app = createHostedApp({ config, hosted, signer }) as unknown as http.RequestListener;
  async function call<T = never>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(base + url, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: response.status, headers: response.headers, body: (await response.json().catch(() => null)) as T };
  }
  return {
    base,
    config,
    db,
    hosted,
    signer,
    clock,
    call,
    owner: { authorization: `Bearer ${OWNER}` },
    visitor: (address: string) => ({ 'x-vercel-forwarded-for': address }),
    async close() {
      server.close();
      server.closeAllConnections();
      await db.$disconnect();
    },
  };
}

/** Runs the real job program, the way the workflow does, with whatever tools are on the PATH. */
export function runJob(github: FakeGitHub, dispatch: Dispatch): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'hosted', 'runner.ts')], {
      env: {
        ...process.env,
        AUTODEPLOY_RUN_ID: dispatch.runId,
        AUTODEPLOY_API_URL: dispatch.api,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${github.base}/identity/${dispatch.githubRunId}?api-version=1`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'given-by-the-machine',
      },
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (output += String(chunk)));
    child.on('close', (code) => resolve({ code, output }));
  });
}
