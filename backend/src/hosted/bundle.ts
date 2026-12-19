import { promises as fs } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

/*
 * Writes .vercel/output, the folder Vercel deploys as it is: the built page as
 * static files, and the API as one function in one file.
 * https://vercel.com/docs/build-output-api
 */
const root = path.resolve(import.meta.dirname, '..', '..', '..');
const out = path.join(root, '.vercel', 'output');
const page = path.join(root, 'frontend', 'dist');
const fn = path.join(out, 'functions', 'api.func');

await fs.access(path.join(page, 'index.html')).catch(() => {
  throw new Error('Build the page first: npm run build.');
});
await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(fn, { recursive: true });
await fs.cp(page, path.join(out, 'static'), { recursive: true });

await build({
  entryPoints: [path.join(import.meta.dirname, 'vercel.ts')],
  outfile: path.join(fn, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // pg looks for an optional native driver. It works without one.
  external: ['pg-native'],
  // Some packages inside are CommonJS and ask for "require".
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
});

const write = (file: string, value: unknown) => fs.writeFile(file, JSON.stringify(value, null, 2));
await write(path.join(fn, 'package.json'), { type: 'module' });
// The same line of Node as the machine that builds. Vercel has only the even ones.
const major = process.versions.node.split('.')[0]!;
await write(path.join(fn, '.vc-config.json'), {
  runtime: `nodejs${['22', '24', '26'].includes(major) ? major : '24'}.x`,
  handler: 'index.mjs',
  launcherType: 'Nodejs',
  shouldAddHelpers: false,
  supportsResponseStreaming: true,
  maxDuration: 30,
});
await write(path.join(out, 'config.json'), {
  version: 3,
  routes: [
    {
      src: '/(.*)',
      headers: {
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin',
        'content-security-policy': "frame-ancestors 'none'",
      },
      continue: true,
    },
    { src: '/assets/(.*)', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '/api(/.*)?', dest: '/api' },
    { handle: 'filesystem' },
  ],
});
const { size } = await fs.stat(path.join(fn, 'index.mjs'));
console.log(`Wrote .vercel/output. The API is ${(size / 1e6).toFixed(1)} MB.`);
