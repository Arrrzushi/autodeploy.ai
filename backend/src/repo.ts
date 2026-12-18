import { promises as fs } from 'node:fs';
import path from 'node:path';
import { mustRun } from './exec.ts';

export interface Checkout {
  dir: string;
  commit: string;
  subject: string;
}

/**
 * Fetches one commit. The protocol list stops git from following a redirect to
 * a local path or a helper, and hooks from the fetched repository never run.
 */
export async function checkout(
  remote: string,
  ref: string,
  dir: string,
  options: { signal?: AbortSignal; onLine?: (line: string) => void; protocol?: 'https' | 'file' } = {},
): Promise<Checkout> {
  const { signal, onLine, protocol = 'https' } = options;
  const safe = [
    '-c', 'protocol.allow=never',
    '-c', `protocol.${protocol}.allow=always`,
    '-c', 'credential.helper=',
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'core.fsmonitor=false',
  ];
  await fs.mkdir(dir, { recursive: true });
  await mustRun('git', ['init', '--quiet', '--', dir], { signal });
  await mustRun(
    'git',
    [...safe, '-C', dir, 'fetch', '--depth', '1', '--no-tags', '--no-recurse-submodules', '--', remote, ref],
    { signal, onLine, timeoutMs: 180_000 },
  ).catch((error: Error) => {
    if (/couldn't find remote ref|not our ref/i.test(error.message)) throw new Error(`There is no branch, tag or commit called "${ref}" in this repository.`);
    if (/could not read Username|Repository not found|Authentication failed/i.test(error.message)) throw new Error('This repository does not exist, or it is private.');
    throw error;
  });
  await mustRun('git', [...safe, '-C', dir, 'checkout', '--quiet', '--detach', 'FETCH_HEAD'], { signal });
  const { stdout } = await mustRun('git', [...safe, '-C', dir, 'log', '-1', '--format=%H%n%s'], { signal });
  const [commit = '', subject = ''] = stdout.trim().split('\n');
  if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new Error('Git did not report a commit.');
  return { dir, commit, subject: subject.slice(0, 200) };
}

/** Reads a file from a checkout. A link that points outside the checkout reads as missing. */
export async function readInside(dir: string, name: string, limit = 512 * 1024): Promise<string | null> {
  try {
    const root = await fs.realpath(dir);
    const real = await fs.realpath(path.join(root, name));
    if (!real.startsWith(root + path.sep)) return null;
    const stat = await fs.stat(real);
    if (!stat.isFile() || stat.size > limit) return null;
    return await fs.readFile(real, 'utf8');
  } catch {
    return null;
  }
}
