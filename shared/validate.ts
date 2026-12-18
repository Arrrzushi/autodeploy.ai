import { SEVERITIES, type Policy, type SeverityRule } from './types.ts';

/*
 * Everything a person can type is checked here, on both sides. Commands are run
 * without a shell, so these checks are the second fence, not the only one: they
 * also stop values that a tool would read as an option, such as a ref named
 * "--upload-pack=...".
 */

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Checked<T> => ({ ok: true, value });
const no = (error: string): Checked<never> => ({ ok: false, error });

export interface RepoAddress {
  url: string;
  owner: string;
  name: string;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

/** Accepts public GitHub repositories over HTTPS only, and returns a rebuilt URL. */
export function checkRepoUrl(input: unknown): Checked<RepoAddress> {
  if (typeof input !== 'string' || input.trim() === '') return no('Enter a GitHub repository address.');
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(/^github\.com\//i.test(text) ? `https://${text}` : text);
  } catch {
    return no('That is not a web address. Use https://github.com/owner/repo.');
  }
  if (url.protocol !== 'https:') return no('The address has to start with https://.');
  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
    return no('Only github.com repositories are supported.');
  }
  if (url.username || url.password || url.port) {
    return no('Remove the user name, password or port from the address.');
  }
  if (url.search || url.hash) return no('Remove everything after the repository name.');
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length !== 2) return no('The address needs an owner and a repository, nothing more.');
  const owner = parts[0]!;
  const name = parts[1]!.replace(/\.git$/i, '');
  if (!OWNER.test(owner)) return no('That owner name is not valid on GitHub.');
  if (!REPO.test(name)) return no('That repository name is not valid on GitHub.');
  return ok({ url: `https://github.com/${owner}/${name}`, owner, name });
}

/** A branch, tag, commit or pull request ref. Follows the rules of git check-ref-format. */
export function checkRef(input: unknown): Checked<string> {
  if (typeof input !== 'string' || input.trim() === '') return no('Enter a branch, tag or commit.');
  const ref = input.trim();
  const bad =
    ref.length > 200 ||
    !/^[A-Za-z0-9_][A-Za-z0-9._/@+-]*$/.test(ref) ||
    ref.includes('..') ||
    ref.includes('//') ||
    ref.includes('@{') ||
    /(^|\/)\./.test(ref) ||
    /(\.lock|\.|\/)$/.test(ref);
  return bad ? no('That is not a valid branch, tag or commit.') : ok(ref);
}

function wholeNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string' && /^\d{1,9}$/.test(value.trim())) return Number(value.trim());
  return null;
}

export function checkPort(input: unknown): Checked<number> {
  const n = wholeNumber(input);
  return n !== null && n >= 1 && n <= 65_535 ? ok(n) : no('Use a port from 1 to 65535.');
}

export function checkPreviewHours(input: unknown): Checked<number> {
  const n = wholeNumber(input);
  return n !== null && n >= 1 && n <= 168 ? ok(n) : no('Use 1 to 168 hours.');
}

export function checkPath(input: unknown): Checked<string> {
  if (typeof input !== 'string') return no('Enter a path such as /health.');
  const path = input.trim();
  return /^\/[A-Za-z0-9._~/-]{0,199}$/.test(path) && !path.startsWith('//')
    ? ok(path)
    : no('Use a path such as /health, without a query.');
}

const RULES: readonly SeverityRule[] = ['hold', 'exception', 'record'];

export function checkPolicy(input: unknown): Checked<Policy> {
  if (typeof input !== 'object' || input === null) return no('The policy is missing.');
  const p = input as Partial<Record<keyof Policy, unknown>>;
  if (p.version !== 1) return no('This policy version is not supported.');
  const raw = p.severities as Record<string, unknown> | null | undefined;
  if (typeof raw !== 'object' || raw === null) return no('The severity rules are missing.');
  const severities = {} as Policy['severities'];
  for (const s of SEVERITIES) {
    const rule = RULES.find((r) => r === raw[s]);
    if (!rule) return no(`Choose what happens to ${s} findings.`);
    severities[s] = rule;
  }
  if (p.exploited !== 'hold' && p.exploited !== 'follow') return no('Choose a rule for exploited findings.');
  if (p.unfixed !== 'follow' && p.unfixed !== 'record') return no('Choose a rule for findings with no fix.');
  const days = wholeNumber(p.maxExceptionDays);
  if (days === null || days < 1 || days > 365) return no('Exceptions can last from 1 to 365 days.');
  const licences = p.deniedLicences;
  if (
    !Array.isArray(licences) ||
    licences.length > 100 ||
    !licences.every((l): l is string => typeof l === 'string' && /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/.test(l))
  ) {
    return no('Write licences as SPDX identifiers, such as AGPL-3.0-only.');
  }
  return ok({
    version: 1,
    severities,
    exploited: p.exploited,
    unfixed: p.unfixed,
    deniedLicences: [...new Set(licences)],
    maxExceptionDays: days,
  });
}

export interface RunRequest {
  repo: RepoAddress;
  ref: string;
  port: number | null;
  healthPath: string | null;
  previewHours: number;
  /** Start a throwaway Postgres next to the app. */
  database: boolean;
}

export type RunRequestErrors = Partial<Record<'repoUrl' | 'ref' | 'port' | 'healthPath' | 'previewHours', string>>;

/** Port and health path are optional: left empty, they come from the repository. */
export function checkRunRequest(
  input: unknown,
): { ok: true; value: RunRequest } | { ok: false; errors: RunRequestErrors } {
  const body = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const blank = (v: unknown) => v === undefined || v === null || v === '';
  const repo = checkRepoUrl(body.repoUrl);
  const ref = checkRef(blank(body.ref) ? 'HEAD' : body.ref);
  const port = blank(body.port) ? ok(null) : checkPort(body.port);
  const healthPath = blank(body.healthPath) ? ok(null) : checkPath(body.healthPath);
  const hours = blank(body.previewHours) ? ok(72) : checkPreviewHours(body.previewHours);
  if (repo.ok && ref.ok && port.ok && healthPath.ok && hours.ok) {
    return {
      ok: true,
      value: {
        repo: repo.value,
        ref: ref.value,
        port: port.value,
        healthPath: healthPath.value,
        previewHours: hours.value,
        database: body.database === true,
      },
    };
  }
  const errors: RunRequestErrors = {};
  if (!repo.ok) errors.repoUrl = repo.error;
  if (!ref.ok) errors.ref = ref.error;
  if (!port.ok) errors.port = port.error;
  if (!healthPath.ok) errors.healthPath = healthPath.error;
  if (!hours.ok) errors.previewHours = hours.error;
  return { ok: false, errors };
}
