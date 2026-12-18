import path from 'node:path';

export interface Config {
  host: string;
  port: number;
  /** Required on every request when set. Required to listen beyond this machine. */
  token: string | null;
  allowedOrigins: string[];
  databaseUrl: string | null;
  dataDir: string;
  /** PKCS8 PEM. When empty, a key is created once in the data folder. */
  signingKey: string | null;
  previewHost: string;
  model: { key: string; baseUrl: string; name: string } | null;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const host = env.HOST || '127.0.0.1';
  const token = env.AUTODEPLOY_TOKEN || null;
  const port = Number(env.PORT || 8206);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('PORT is not a valid port number.');
  if (!LOOPBACK.has(host) && !token) {
    // Anyone who can reach this API can start containers on this machine.
    throw new Error('Set AUTODEPLOY_TOKEN before listening on an address other than 127.0.0.1.');
  }
  if (token && token.length < 24) throw new Error('AUTODEPLOY_TOKEN has to be at least 24 characters.');
  return {
    host,
    port,
    token,
    allowedOrigins: (env.FRONTEND_URLS || 'http://127.0.0.1:8106,http://localhost:8106,http://localhost:5173')
      .split(',')
      .map((s) => s.trim().replace(/\/$/, ''))
      .filter(Boolean),
    databaseUrl: env.DATABASE_URL || null,
    dataDir: path.resolve(env.DATA_DIR || path.join(import.meta.dirname, '..', 'data')),
    signingKey: env.AUTODEPLOY_SIGNING_KEY?.replace(/\\n/g, '\n') || null,
    previewHost: env.PREVIEW_HOST || '127.0.0.1',
    model: env.AI_API_KEY
      ? {
          key: env.AI_API_KEY,
          baseUrl: (env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
          name: env.AI_MODEL || '',
        }
      : null,
  };
}
