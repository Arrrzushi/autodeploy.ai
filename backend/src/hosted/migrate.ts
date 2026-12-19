import { spawnSync } from 'node:child_process';
import path from 'node:path';

/** Part of the Vercel build. Only a production build may change the database. */
const { VERCEL_ENV, DATABASE_URL } = process.env;
if (VERCEL_ENV !== 'production' || !DATABASE_URL) {
  console.log(`No migration: ${DATABASE_URL ? 'this is not a production build' : 'DATABASE_URL is not set'}.`);
} else {
  const backend = path.resolve(import.meta.dirname, '..', '..');
  const { status } = spawnSync('npm', ['run', 'migrate'], { cwd: backend, stdio: 'inherit' });
  process.exitCode = status ?? 1;
}
