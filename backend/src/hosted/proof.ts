import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPORT_LIMITS } from '../../../shared/hosted.ts';
import type { PreviewProof } from '../../../shared/types.ts';
import { run } from '../exec.ts';

const READ = 64 * 1024;

async function start(response: Response): Promise<string | null> {
  if (!/^(text\/|application\/(json|.*\+json|xhtml))/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= READ) break;
  }
  return Buffer.concat(chunks).toString('utf8').slice(0, 1000);
}

/** Asks the running preview for its front page, the way a visitor would, and keeps what came back. */
export async function lookAt(address: string): Promise<{ proof: PreviewProof; screenshot: Buffer | null }> {
  const url = `http://${address}/`;
  const began = performance.now();
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  const ms = Math.round(performance.now() - began);
  const text = await start(response);
  const screenshot = await photograph(url);
  return {
    proof: { path: '/', status: response.status, contentType: response.headers.get('content-type'), ms, text, screenshot: screenshot !== null, takenAt: new Date().toISOString() },
    screenshot,
  };
}

/** Best effort: a preview that answers has passed, with or without a picture. Chrome keeps its own sandbox. */
async function photograph(url: string): Promise<Buffer | null> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'autodeploy-shot-'));
  const file = path.join(dir, 'page.png');
  try {
    await run(
      'google-chrome',
      [
        '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
        `--user-data-dir=${path.join(dir, 'profile')}`, '--window-size=1200,750', '--virtual-time-budget=5000', `--screenshot=${file}`, url,
      ],
      { timeoutMs: 40_000 },
    );
    const png = await fs.readFile(file);
    return png.length <= REPORT_LIMITS.screenshotBytes ? png : null;
  } catch {
    return null;
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}
