import { createHash } from 'node:crypto';

/** Settings of the hosted mode. There is no file fallback here: a serverless disk does not last. */
export interface HostedConfig {
  databaseUrl: string;
  /** The address the job reports to. Also the audience its GitHub identity has to name. */
  publicUrl: string;
  /** Lets the owner start any public repository, change the policy and write exceptions. */
  ownerToken: string;
  signingKey: string;
  github: { token: string; api: string; repository: string; workflow: string; branch: string };
  /** Where GitHub publishes the keys that sign job identities. */
  oidc: { issuer: string; jwks: string };
  limits: { perVisitor: number; perDay: number; active: number; reuseHours: number; repoMegabytes: number };
  /** Key for hashing visitor addresses. */
  visitorKey: string;
  /** Trust the address header that Vercel sets. Nothing sets it when the API runs elsewhere. */
  trustVercelHeaders: boolean;
}

const ISSUER = 'https://token.actions.githubusercontent.com';

/** Throws with the names of what is missing, never with a value. */
export function readHostedConfig(env: NodeJS.ProcessEnv = process.env): HostedConfig {
  const production = env.VERCEL_PROJECT_PRODUCTION_URL;
  const publicUrl = (env.HOSTED_URL || (production ? `https://${production}` : '')).replace(/\/+$/, '');
  const needed = {
    DATABASE_URL: env.DATABASE_URL,
    AUTODEPLOY_TOKEN: env.AUTODEPLOY_TOKEN,
    AUTODEPLOY_SIGNING_KEY: env.AUTODEPLOY_SIGNING_KEY,
    HOSTED_GITHUB_TOKEN: env.HOSTED_GITHUB_TOKEN,
    HOSTED_URL: publicUrl,
  };
  const missing = Object.entries(needed).filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) throw new Error(`These settings are missing: ${missing.join(', ')}.`);
  if (needed.AUTODEPLOY_TOKEN!.length < 24) throw new Error('AUTODEPLOY_TOKEN has to be at least 24 characters.');
  if (!/^https:\/\/[^\s/]+$/.test(publicUrl) && !/^http:\/\/127\.0\.0\.1:\d+$/.test(publicUrl)) {
    throw new Error('HOSTED_URL has to be an https address without a path.');
  }
  const repository = env.HOSTED_REPOSITORY || 'Arrrzushi/autodeploy.ai';
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repository)) throw new Error('HOSTED_REPOSITORY has to look like owner/name.');
  const limit = (name: string, fallback: number, most: number) => {
    const value = env[name] ? Number(env[name]) : fallback;
    if (!Number.isInteger(value) || value < 0 || value > most) throw new Error(`${name} has to be a whole number from 0 to ${most}.`);
    return value;
  };
  return {
    databaseUrl: needed.DATABASE_URL!,
    publicUrl,
    ownerToken: needed.AUTODEPLOY_TOKEN!,
    signingKey: needed.AUTODEPLOY_SIGNING_KEY!.replace(/\\n/g, '\n').replace(/^"|"$/g, ''),
    github: {
      token: needed.HOSTED_GITHUB_TOKEN!,
      api: 'https://api.github.com',
      repository,
      workflow: 'hosted-run.yml',
      branch: 'main',
    },
    oidc: { issuer: ISSUER, jwks: `${ISSUER}/.well-known/jwks` },
    limits: {
      perVisitor: limit('HOSTED_PER_VISITOR', 2, 50),
      perDay: limit('HOSTED_PER_DAY', 10, 100),
      active: limit('HOSTED_ACTIVE', 2, 10),
      reuseHours: limit('HOSTED_REUSE_HOURS', 24, 720),
      repoMegabytes: 200,
    },
    visitorKey: createHash('sha256').update(`visitor address\0${needed.AUTODEPLOY_TOKEN!}`).digest('hex'),
    trustVercelHeaders: env.VERCEL === '1',
  };
}
