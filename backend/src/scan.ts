import { promises as fs } from 'node:fs';
import path from 'node:path';
import { inventoryHash } from '../../shared/record.ts';
import { parseSpdx, parseTrivy } from '../../shared/scan.ts';
import type { InventoryEvidence, VulnerabilityEvidence } from '../../shared/types.ts';
import { mustRun, run } from './exec.ts';

type Options = { signal?: AbortSignal; onLine?: (line: string) => void };

/** Lists every component with Syft. The SPDX file is kept so it can be handed on. */
export async function takeInventory(ref: string, outFile: string, options: Options): Promise<InventoryEvidence> {
  await fs.mkdir(path.dirname(outFile), { recursive: true });
  await mustRun('syft', ['scan', `docker:${ref}`, '--output', `spdx-json=${outFile}`], { ...options, timeoutMs: 10 * 60_000 });
  const components = parseSpdx(await fs.readFile(outFile, 'utf8'));
  return { components, tool: await version('syft'), hash: await inventoryHash(components) };
}

/** Checks the image with Trivy. Every severity is kept: the policy decides, not the scanner. */
export async function scanImage(
  ref: string,
  outFile: string,
  exploited: ExploitedList | null,
  options: Options,
): Promise<VulnerabilityEvidence> {
  await mustRun(
    'trivy',
    ['image', '--image-src', 'docker', '--scanners', 'vuln', '--format', 'json', '--output', outFile, '--no-progress', ref],
    { ...options, timeoutMs: 15 * 60_000 },
  );
  const { findings, targets } = parseTrivy(await fs.readFile(outFile, 'utf8'), exploited?.ids ?? null);
  return {
    findings,
    targets,
    tool: await version('trivy'),
    scannedAt: new Date().toISOString(),
    exploitedListDate: exploited?.date ?? null,
  };
}

async function version(tool: 'syft' | 'trivy'): Promise<string> {
  const { stdout } = await run(tool, tool === 'syft' ? ['version', '--output', 'json'] : ['--version'], { timeoutMs: 10_000 });
  const found = stdout.match(/\d+\.\d+\.\d+/)?.[0];
  return `${tool === 'syft' ? 'Syft' : 'Trivy'}${found ? ` ${found}` : ''}`;
}

export interface ExploitedList {
  ids: ReadonlySet<string>;
  date: string;
}

const KEV = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
let cached: { at: number; list: ExploitedList } | null = null;

/** The public CISA list of vulnerabilities known to be used in attacks. Kept for six hours. */
export async function exploitedList(url = KEV): Promise<ExploitedList | null> {
  if (cached && Date.now() - cached.at < 6 * 3_600_000) return cached.list;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { catalogVersion?: string; vulnerabilities?: { cveID?: string }[] };
    const ids = new Set((body.vulnerabilities ?? []).map((v) => v.cveID).filter((id): id is string => Boolean(id)));
    if (ids.size === 0 || !body.catalogVersion) return null;
    cached = { at: Date.now(), list: { ids, date: body.catalogVersion.replaceAll('.', '-') } };
    return cached.list;
  } catch {
    // The record then says the list was not checked, instead of claiming a clean result.
    return null;
  }
}
