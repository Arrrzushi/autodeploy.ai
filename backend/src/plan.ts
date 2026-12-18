import { promises as fs } from 'node:fs';
import type { DockerfileLine, PlanEvidence } from '../../shared/types.ts';
import { checkPath, checkPort } from '../../shared/validate.ts';
import type { Config } from './config.ts';
import { askForDockerfile } from './model.ts';
import { readInside } from './repo.ts';

interface PackageJson {
  main?: string;
  engines?: { node?: string };
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const line = (code: string, reason = ''): DockerfileLine => ({ code, reason });
const NODE_LINES = ['22', '24', '26'];

/** Picks a supported Node line from "engines" or .nvmrc. Anything else gets 24. */
export function nodeMajor(wanted: string | undefined | null): string {
  const major = wanted?.match(/\d+/)?.[0];
  return major && NODE_LINES.includes(major) ? major : '24';
}

function healthcheck(port: number, healthPath: string): DockerfileLine {
  return line(
    `HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO /dev/null http://127.0.0.1:${port}${healthPath} || exit 1`,
    'Docker can tell a hung process from a working one.',
  );
}

function nodeDockerfile(pkg: PackageJson, files: Set<string>, major: string, port: number, healthPath: string): DockerfileLine[] {
  const base = `node:${major}-alpine`;
  const manager = files.has('pnpm-lock.yaml') ? 'pnpm' : files.has('yarn.lock') ? 'yarn' : 'npm';
  const lock = { pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock', npm: 'package-lock.json' }[manager];
  const locked = files.has(lock);
  const corepack = manager === 'npm' ? '' : 'corepack enable && ';
  const install = {
    npm: locked ? 'npm ci' : 'npm install',
    pnpm: 'pnpm install --frozen-lockfile',
    yarn: 'yarn install --frozen-lockfile',
  }[manager];
  const production = { npm: `${install} --omit=dev`, pnpm: `${install} --prod`, yarn: `${install} --production` }[manager];
  const built = Boolean(pkg.scripts?.build);
  const script = pkg.scripts?.start?.trim();
  // "node server.js" does not need a package manager to start it. Anything more involved keeps it.
  const plain = !pkg.scripts?.prestart && script?.match(/^node((?: [\w./=-]+)+)$/)?.[1]?.trim().split(' ');
  const start = script
    ? plain ? ['node', ...plain] : [manager, 'start']
    : ['node', pkg.main || ['server.js', 'app.js', 'index.js'].find((f) => files.has(f)) || 'index.js'];
  const out: DockerfileLine[] = [
    line(`FROM ${base} AS base`, 'Alpine keeps the inventory short: fewer packages, fewer findings.'),
    line('WORKDIR /app'),
    line(`COPY package.json ${locked ? lock : 'package*.json'} ./`, 'Copied first, so dependencies are cached until they change.'),
    line('FROM base AS deps'),
    line(
      `RUN ${corepack}${production}`,
      locked ? 'Installs exactly what the lock file says, without development tools.' : 'No lock file was found, so two builds may differ.',
    ),
  ];
  if (built) {
    out.push(
      line('FROM base AS build', 'The build tools stay in this stage and do not ship.'),
      line(`RUN ${corepack}${install}`),
      line('COPY . .'),
      line(`RUN ${corepack}${manager} run build`),
    );
  }
  out.push(
    line(`FROM ${base}`),
    line('WORKDIR /app'),
    line(`ENV NODE_ENV=production PORT=${port}`),
    line('COPY --from=deps /app/node_modules ./node_modules'),
    line(built ? 'COPY --from=build /app ./src-build' : 'COPY . .'),
    ...(start[0] === 'node'
      ? [line('RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn* /opt/yarn*', 'The app never calls npm, and npm brings packages and findings of its own.')]
      : []),
    line('USER node', 'A break-in does not start with root.'),
    line(`EXPOSE ${port}`),
    healthcheck(port, healthPath),
    line(`CMD ${JSON.stringify(start)}`, 'Runs directly, without a shell, so stop signals arrive.'),
  );
  if (built) {
    // Keep production modules only: copy the built tree, then lay the clean modules over it.
    const at = out.findIndex((l) => l.code.startsWith('COPY --from=deps'));
    out.splice(
      at,
      2,
      line('COPY --from=build /app ./'),
      line('RUN rm -rf node_modules', 'Drops the development modules that came with the build.'),
      line('COPY --from=deps /app/node_modules ./node_modules'),
    );
  }
  return out;
}

function staticDockerfile(files: Set<string>, major: string, outDir: string): DockerfileLine[] {
  const locked = files.has('package-lock.json');
  return [
    line(`FROM node:${major}-alpine AS build`, 'Node is only needed to build. It does not ship.'),
    line('WORKDIR /app'),
    line('COPY package*.json ./', 'Copied first, so dependencies are cached until they change.'),
    line(locked ? 'RUN npm ci' : 'RUN npm install', locked ? 'Installs exactly what the lock file says.' : 'No lock file was found, so two builds may differ.'),
    line('COPY . .'),
    line('RUN npm run build'),
    line('FROM nginxinc/nginx-unprivileged:stable-alpine', 'A small web server that never runs as root.'),
    line(`COPY --from=build /app/${outDir} /usr/share/nginx/html`),
    line('EXPOSE 8080'),
    healthcheck(8080, '/'),
  ];
}

function pythonDockerfile(requirements: string, files: Set<string>, port: number, healthPath: string): DockerfileLine[] {
  const entry = ['main', 'app', 'server'].find((m) => files.has(`${m}.py`)) ?? 'main';
  const has = (name: string) => new RegExp(`^${name}\\b`, 'mi').test(requirements);
  const start = has('fastapi')
    ? ['uvicorn', `${entry}:app`, '--host', '0.0.0.0', '--port', String(port)]
    : has('gunicorn')
      ? ['gunicorn', '--bind', `0.0.0.0:${port}`, `${entry}:app`]
      : ['python', `${entry}.py`];
  return [
    line('FROM python:3.14-alpine', 'Alpine keeps the inventory short: fewer packages, fewer findings.'),
    line('WORKDIR /app'),
    line('COPY requirements.txt ./', 'Copied first, so dependencies are cached until they change.'),
    line('RUN pip install --no-cache-dir -r requirements.txt'),
    line('COPY . .'),
    line(`ENV PORT=${port}`),
    line('USER nobody', 'A break-in does not start with root.'),
    line(`EXPOSE ${port}`),
    healthcheck(port, healthPath),
    line(`CMD ${JSON.stringify(start)}`, 'Runs directly, without a shell, so stop signals arrive.'),
  ];
}

function goDockerfile(port: number): DockerfileLine[] {
  return [
    line('FROM golang:1-alpine AS build', 'The compiler stays in this stage and does not ship.'),
    line('WORKDIR /src'),
    line('COPY go.* ./', 'Copied first, so modules are cached until they change.'),
    line('RUN go mod download'),
    line('COPY . .'),
    line('RUN CGO_ENABLED=0 go build -trimpath -o /app .', 'One static file, so the final image needs no system libraries.'),
    line("RUN rm -rf .git .env* go.mod go.sum && find . -name '*.go' -type f -delete", 'Leaves the pages and files the program reads while it runs.'),
    line('FROM gcr.io/distroless/static-debian13:nonroot', 'No shell and no package manager, and it never runs as root.'),
    line('WORKDIR /srv'),
    line('COPY --from=build /app /app'),
    line('COPY --from=build /src ./'),
    line(`ENV PORT=${port}`),
    line(`EXPOSE ${port}`),
    line('CMD ["/app"]'),
  ];
}

/** Notes for a Dockerfile we did not write. Only says what the line itself shows. */
export function explainDockerfile(source: string): DockerfileLine[] {
  return source
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '' && !/^\s*#/.test(l))
    .map((code) => {
      const [word = '', rest = ''] = code.trim().split(/\s+(.*)/s);
      const image = rest.split(/\s+/)[0] ?? '';
      switch (word.toUpperCase()) {
        case 'FROM':
          if (image.includes('@sha256:')) return line(code, 'Pinned by digest, so every build starts from the same image.');
          if (!image.includes(':') || image.endsWith(':latest')) return line(code, 'No fixed version. This base can change between builds.');
          return line(code, 'Pinned by tag. The tag can still move to a newer image.');
        case 'USER':
          return line(code, /^(root|0)\b/.test(rest) ? 'Runs as root.' : 'Does not run as root.');
        case 'HEALTHCHECK':
          return line(code, 'Docker can tell a hung process from a working one.');
        case 'ADD':
          return line(code, /https?:/.test(rest) ? 'Downloads a file during the build without checking it.' : '');
        default:
          return line(code);
      }
    });
}

export function portFromDockerfile(source: string): number | null {
  const env = source.match(/^\s*ENV\s+(?:.*\s)?PORT[=\s]+(\d+)/im)?.[1];
  const expose = source.match(/^\s*EXPOSE\s+(\d+)/im)?.[1];
  const checked = checkPort(env ?? expose ?? '');
  return checked.ok ? checked.value : null;
}

export interface Plan {
  evidence: PlanEvidence;
  /** Set when the repository has no Dockerfile of its own. */
  write: string | null;
}

export async function makePlan(
  dir: string,
  wanted: { port: number | null; healthPath: string | null },
  model: Config['model'],
): Promise<Plan> {
  const files = new Set((await fs.readdir(dir)).filter((f) => f !== '.git'));
  const own = await readInside(dir, 'Dockerfile');
  const rawPkg = await readInside(dir, 'package.json');
  const requirements = await readInside(dir, 'requirements.txt');
  let pkg: PackageJson | null = null;
  if (rawPkg) {
    try {
      pkg = JSON.parse(rawPkg) as PackageJson;
    } catch {
      throw new Error('package.json is not valid JSON.');
    }
  }
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const major = nodeMajor(pkg?.engines?.node ?? (await readInside(dir, '.nvmrc')));

  let stack = 'Unknown';
  if (pkg) {
    const known = [['next', 'Next.js'], ['@nestjs/core', 'NestJS'], ['fastify', 'Fastify'], ['express', 'Express'], ['vite', 'Vite site']].find(([d]) => deps[d!]);
    stack = known ? known[1]! : 'Node.js';
  } else if (requirements !== null) {
    stack = /^fastapi\b/im.test(requirements) ? 'FastAPI' : /^flask\b/im.test(requirements) ? 'Flask' : 'Python';
  } else if (files.has('go.mod')) stack = 'Go';

  const isStatic = stack === 'Vite site' && !pkg?.scripts?.start;
  const ownPort = own ? portFromDockerfile(own) : null;
  const port = wanted.port ?? ownPort ?? (isStatic ? 8080 : stack === 'FastAPI' ? 8000 : 3000);
  const healthPath = wanted.healthPath ?? (await findHealthPath(dir, files)) ?? '/';

  let source: PlanEvidence['source'] = 'template';
  let dockerfile: DockerfileLine[];
  if (own) {
    source = 'repository';
    dockerfile = explainDockerfile(own);
  } else if (isStatic) dockerfile = staticDockerfile(files, major, 'dist');
  else if (pkg) dockerfile = nodeDockerfile(pkg, files, major, port, healthPath);
  else if (requirements !== null) dockerfile = pythonDockerfile(requirements, files, port, healthPath);
  else if (stack === 'Go') dockerfile = goDockerfile(port);
  else if (model) {
    source = 'model';
    dockerfile = explainDockerfile(await askForDockerfile(model, [...files], port));
  } else {
    throw new Error('There is no Dockerfile in this repository and no template for its stack. Add a Dockerfile and run it again.');
  }

  const root = !dockerfile.some((l) => /^USER\s+(?!root|0\b)/i.test(l.code) || /nonroot|unprivileged/.test(l.code));
  return {
    write: own ? null : `${dockerfile.map((l) => l.code).join('\n')}\n`,
    evidence: {
      stack,
      source,
      port,
      healthPath,
      dockerfile,
      facts: [
        { label: 'Stack', value: stack },
        { label: 'Dockerfile', value: { repository: 'From the repository', template: 'Written from a template', model: 'Written by a language model' }[source] },
        { label: 'Listens on', value: String(port) },
        { label: 'Health path', value: healthPath },
        { label: 'Runs as root', value: root ? 'Yes' : 'No' },
      ],
    },
  };
}

async function findHealthPath(dir: string, files: Set<string>): Promise<string | null> {
  for (const name of ['server.js', 'app.js', 'index.js', 'server.ts', 'app.ts', 'index.ts', 'main.py', 'app.py', 'main.go']) {
    if (!files.has(name)) continue;
    const found = (await readInside(dir, name))?.match(/['"`](\/(?:api\/)?(?:healthz?|status|ready|livez))['"`]/)?.[1];
    const checked = checkPath(found);
    if (checked.ok) return checked.value;
  }
  return null;
}
