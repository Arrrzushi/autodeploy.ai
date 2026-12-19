import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { RunnerSource } from '../../../shared/types.ts';
import { RequestError } from '../errors.ts';
import type { HostedConfig } from './config.ts';

export interface JobIdentity {
  githubRunId: bigint;
  source: RunnerSource;
}

/**
 * Reads the identity GitHub signed for a job and checks that it is our workflow,
 * from our main branch, started through the API, on GitHub's own machine, for us.
 */
export function identityReader(config: Pick<HostedConfig, 'github' | 'oidc' | 'publicUrl'>): (token: string) => Promise<JobIdentity> {
  const keys = createRemoteJWKSet(new URL(config.oidc.jwks), { timeoutDuration: 5000 });
  const { repository, workflow, branch } = config.github;
  const expected: Record<string, string> = {
    repository,
    workflow_ref: `${repository}/.github/workflows/${workflow}@refs/heads/${branch}`,
    ref: `refs/heads/${branch}`,
    event_name: 'workflow_dispatch',
    runner_environment: 'github-hosted',
    // A run started again by hand would repeat a run that already has its result.
    run_attempt: '1',
  };
  return async (token) => {
    const refuse = () => new RequestError(401, 'This is not the identity of a job that may report here.');
    if (token.length > 8192) throw refuse();
    const { payload } = await jwtVerify(token, keys, {
      issuer: config.oidc.issuer,
      audience: config.publicUrl,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat'],
      maxTokenAge: '15 minutes',
      clockTolerance: 30,
    }).catch(() => {
      throw refuse();
    });
    for (const [name, value] of Object.entries(expected)) if (payload[name] !== value) throw refuse();
    const runId = payload.run_id;
    const commit = payload.workflow_sha;
    if (typeof runId !== 'string' || !/^\d{1,18}$/.test(runId) || typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) throw refuse();
    return {
      githubRunId: BigInt(runId),
      source: {
        kind: 'github-actions',
        url: `https://github.com/${repository}/actions/runs/${runId}`,
        workflow: expected.workflow_ref!,
        workflowCommit: commit,
      },
    };
  };
}

export const newToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export const sameText = (a: string, b: string): boolean => {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y);
};

/** One visitor is one IPv4 address or one IPv6 /64, which is what a home connection gets. */
export function visitorId(address: string, key: string): string {
  let who = address.trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  if (isIPv6(who)) {
    const [head = '', tail] = who.split('%')[0]!.split('::');
    const left = head.split(':').filter(Boolean);
    const right = (tail ?? '').split(':').filter(Boolean);
    const full = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
    who = full.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, '')).join(':');
  }
  return createHmac('sha256', key).update(who).digest('hex').slice(0, 32);
}
