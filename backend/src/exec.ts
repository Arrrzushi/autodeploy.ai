import { spawn } from 'node:child_process';

/*
 * The only place that starts a program. There is no shell: the arguments go to
 * the program as a list, so a value such as "main; rm -rf /" is one odd string
 * and never a second command.
 */

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class ToolMissingError extends Error {
  readonly tool: string;
  constructor(tool: string) {
    super(`${tool.charAt(0).toUpperCase()}${tool.slice(1)} is not installed on this server.`);
    this.name = 'ToolMissingError';
    this.tool = tool;
  }
}

const TOOLS = ['git', 'docker', 'syft', 'trivy'] as const;
export type Tool = (typeof TOOLS)[number];
/** Chrome is only used to take a picture of a preview, so nothing reports it as missing. */
type Program = Tool | 'google-chrome';

const KEEP = 4 * 1024 * 1024;

/** Only what the tools need. Keys for this server must not leak into a build. */
export function toolEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && /^(PATH|HOME|TMPDIR|LANG|LC_ALL|HTTPS?_PROXY|NO_PROXY|DOCKER_.*|TRIVY_.*|SYFT_.*)$/i.test(key)) {
      env[key] = value;
    }
  }
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', ...extra };
}

export function run(tool: Program, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  if (args.some((a) => a.includes('\0'))) throw new Error('An argument contains a null byte.');
  return new Promise((resolve, reject) => {
    const child = spawn(tool, args, {
      cwd: options.cwd,
      env: toolEnv(options.env),
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: options.signal,
    });
    const limit = options.timeoutMs;
    const timer = limit
      ? setTimeout(() => {
          child.kill('SIGKILL');
          // Do not wait for "close": a grandchild may still hold the pipes open.
          reject(new Error(`${tool} ran longer than ${Math.ceil(limit / 1000)} s and was stopped.`));
        }, limit)
      : undefined;
    const out = { stdout: '', stderr: '' };
    const collect = (name: 'stdout' | 'stderr') => {
      let rest = '';
      child[name].setEncoding('utf8');
      child[name].on('data', (chunk: string) => {
        out[name] = (out[name] + chunk).slice(-KEEP);
        if (!options.onLine) return;
        const lines = (rest + chunk).split(/\r?\n/);
        rest = (lines.pop() ?? '').slice(-KEEP);
        for (const line of lines) if (line.trim()) options.onLine(line);
      });
      child[name].on('end', () => {
        if (rest.trim()) options.onLine?.(rest);
      });
    };
    collect('stdout');
    collect('stderr');
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(error.code === 'ENOENT' && !options.cwd ? new ToolMissingError(tool) : error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, ...out });
    });
  });
}

/** Like run, but a non-zero exit is an error that carries the last line the tool wrote. */
export async function mustRun(tool: Program, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  const result = await run(tool, args, options);
  if (result.code !== 0) {
    const last = result.stderr.trim().split('\n').pop() || result.stdout.trim().split('\n').pop();
    throw new Error(`${tool} ${args[0] ?? ''} stopped with code ${result.code}. ${last ?? ''}`.trim());
  }
  return result;
}

const VERSION_ARGS: Record<Tool, string[]> = {
  git: ['--version'],
  docker: ['version', '--format', '{{.Server.Version}}'],
  syft: ['version', '--output', 'json'],
  trivy: ['--version'],
};

/** Which tools answer right now. For Docker this asks the daemon, not only the client. */
export async function checkTools(): Promise<Record<Tool, string | null>> {
  const entries = await Promise.all(
    TOOLS.map(async (tool) => {
      try {
        const { code, stdout } = await run(tool, VERSION_ARGS[tool], { timeoutMs: 5000 });
        const version = stdout.match(/\d+\.\d+(\.\d+)?/)?.[0] ?? null;
        return [tool, code === 0 ? version : null] as const;
      } catch {
        return [tool, null] as const;
      }
    }),
  );
  return Object.fromEntries(entries) as Record<Tool, string | null>;
}
