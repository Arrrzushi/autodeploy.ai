import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SmokeCheck } from '../../shared/types.ts';
import { mustRun, run } from './exec.ts';

const LABEL = 'autodeploy.run';
export const imageRef = (runId: string) => `autodeploy/${runId}:run`;

/** Reads "#8 [build 3/7] RUN ..." lines and reports how far the build is, from 0 to 1. */
export function buildProgress(): (line: string) => number {
  const stages = new Map<string, { total: number; seen: Set<number> }>();
  let best = 0;
  return (line) => {
    const m = line.match(/^#\d+ \[(?:([^\]]*?)\s+)?(\d+)\/(\d+)\]/);
    if (m) {
      const name = m[1] ?? '';
      const stage = stages.get(name) ?? { total: Number(m[3]), seen: new Set<number>() };
      stage.seen.add(Number(m[2]));
      stages.set(name, stage);
      let total = 0;
      let seen = 0;
      for (const s of stages.values()) {
        total += s.total;
        seen += s.seen.size;
      }
      // A step shows up when it starts, so the last one is not finished yet.
      best = Math.max(best, Math.min(0.95, (seen - 1) / total));
    }
    return best;
  };
}

export async function buildImage(
  runId: string,
  dir: string,
  dockerfilePath: string,
  options: { signal?: AbortSignal; onLine: (line: string) => void },
): Promise<{ digest: string; ref: string; sizeBytes: number | null }> {
  const ref = imageRef(runId);
  const idFile = path.join(path.dirname(dir), 'image-id');
  await mustRun(
    'docker',
    ['build', '--progress=plain', '--label', `${LABEL}=${runId}`, '--iidfile', idFile, '--tag', ref, '--file', dockerfilePath, dir],
    { ...options, timeoutMs: 20 * 60_000, env: { DOCKER_BUILDKIT: '1' } },
  );
  const digest = (await fs.readFile(idFile, 'utf8')).trim();
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw new Error('Docker did not report an image digest.');
  const size = await run('docker', ['image', 'inspect', '--format', '{{.Size}}', ref]);
  return { digest, ref, sizeBytes: /^\d+$/.test(size.stdout.trim()) ? Number(size.stdout.trim()) : null };
}

export interface Stack {
  address: string;
  container: string;
}

/**
 * Starts the image on its own network with limits. When the run wants a
 * database, a Postgres container with a one-time password joins that network
 * and is not reachable from anywhere else.
 */
export async function startStack(
  runId: string,
  kind: 'smoke' | 'preview',
  port: number,
  database: boolean,
  signal?: AbortSignal,
): Promise<Stack> {
  const name = `autodeploy-${runId}-${kind}`;
  const label = ['--label', `${LABEL}=${runId}`, '--label', `autodeploy.kind=${kind}`];
  await stopStack(runId, kind);
  await mustRun('docker', ['network', 'create', ...label, name], { signal });
  const env: Record<string, string> = { PORT: String(port) };
  const limits = ['--security-opt', 'no-new-privileges', '--pids-limit', '256', '--memory', '512m', '--cpus', '1'];
  if (database) {
    const password = randomBytes(18).toString('hex');
    await mustRun(
      'docker',
      ['run', '--detach', ...label, '--name', `${name}-db`, '--network', name, '--network-alias', 'db', '--memory', '256m', '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_DB=app', 'postgres:17-alpine'],
      // Passed through the environment so it does not show up in the process list.
      { signal, env: { POSTGRES_PASSWORD: password } },
    );
    await waitFor(async () => (await run('docker', ['exec', `${name}-db`, 'pg_isready', '--username', 'postgres'], { signal })).code === 0, 60_000, 'The preview database did not start.', signal);
    env.DATABASE_URL = `postgresql://postgres:${password}@db:5432/app`;
  }
  const { stdout } = await mustRun(
    'docker',
    ['run', '--detach', ...label, '--name', name, '--network', name, ...limits, '--publish', `127.0.0.1::${port}`, ...Object.keys(env).flatMap((key) => ['--env', key]), imageRef(runId)],
    { signal, env },
  );
  const container = stdout.trim();
  const mapped = await run('docker', ['port', name, `${port}/tcp`], { signal });
  const address = mapped.stdout.match(/127\.0\.0\.1:(\d+)/)?.[0];
  if (!address) {
    // Docker drops the port when the program has already ended.
    const state = await run('docker', ['inspect', '--format', '{{.State.Running}} {{.State.ExitCode}}', name], { signal });
    const [running, code] = state.stdout.trim().split(' ');
    throw new Error(
      running === 'false'
        ? `The app stopped right after it started, with exit code ${code}. The log has its last lines.`
        : `The container does not publish port ${port}.`,
    );
  }
  return { address, container };
}

export async function stopStack(runId: string, kind: 'smoke' | 'preview'): Promise<void> {
  const name = `autodeploy-${runId}-${kind}`;
  // "rm --force" succeeds when there is nothing to remove, so a failure here means Docker itself is unwell.
  await run('docker', ['rm', '--force', '--volumes', name, `${name}-db`]);
  await run('docker', ['network', 'rm', '--force', name]);
}

export const containerLogs = async (runId: string, kind: 'smoke' | 'preview'): Promise<string[]> => {
  const { stdout, stderr } = await run('docker', ['logs', '--tail', '40', `autodeploy-${runId}-${kind}`]);
  return `${stdout}\n${stderr}`.split('\n').filter((l) => l.trim());
};

async function waitFor(test: () => Promise<boolean>, timeoutMs: number, message: string, signal?: AbortSignal): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    signal?.throwIfAborted();
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(message);
}

async function ask(url: string): Promise<{ status: number; ms: number } | { error: string }> {
  const started = performance.now();
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    await response.body?.cancel();
    return { status: response.status, ms: Math.round(performance.now() - started) };
  } catch {
    return { error: 'no answer' };
  }
}

const staysUp = async (name: string): Promise<boolean> =>
  (await run('docker', ['inspect', '--format', '{{.State.Running}} {{.RestartCount}}', name])).stdout.trim() === 'true 0';

/** Waits until the app answers at all. Gives up early when its container has stopped. */
export async function untilItAnswers(
  name: string,
  address: string,
  healthPath: string,
  options: { signal?: AbortSignal; timeoutMs?: number; onProgress?: (share: number) => void } = {},
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    options.signal?.throwIfAborted();
    if ('status' in (await ask(`http://${address}${healthPath}`))) return true;
    if (!(await staysUp(name))) return false;
    options.onProgress?.(Math.min(0.8, (Date.now() - started) / timeoutMs));
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/** Waits for the app to answer at all, then records what it says on each path. */
export async function smokeTest(
  runId: string,
  address: string,
  healthPath: string,
  options: { signal?: AbortSignal; timeoutMs?: number; onProgress?: (share: number) => void } = {},
): Promise<SmokeCheck[]> {
  await untilItAnswers(`autodeploy-${runId}-smoke`, address, healthPath, options);
  const health = await ask(`http://${address}${healthPath}`);
  const checks: SmokeCheck[] = [
    {
      name: `GET ${healthPath}`,
      expected: '200 to 299',
      actual: 'status' in health ? String(health.status) : health.error,
      ok: 'status' in health && health.status >= 200 && health.status < 300,
      ms: 'ms' in health ? health.ms : null,
    },
  ];
  if (healthPath !== '/') {
    const home = await ask(`http://${address}/`);
    checks.push({
      name: 'GET /',
      expected: 'below 500',
      actual: 'status' in home ? String(home.status) : home.error,
      ok: 'status' in home && home.status < 500,
      ms: 'ms' in home ? home.ms : null,
    });
  }
  const running = await staysUp(`autodeploy-${runId}-smoke`);
  checks.push({ name: 'Container stays up', expected: 'running', actual: running ? 'running' : 'stopped', ok: running, ms: null });
  return checks;
}
