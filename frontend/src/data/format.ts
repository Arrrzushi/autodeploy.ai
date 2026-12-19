import type { GateId, GateState, Run } from '../../../shared/types.ts';

export const GATE_NAME: Record<GateId, string> = {
  plan: 'Plan',
  build: 'Build',
  smoke: 'Smoke test',
  inventory: 'Inventory',
  vulnerabilities: 'Vulnerabilities',
  preview: 'Preview',
};

const dayTime = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const full = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export const when = (iso: string): string => dayTime.format(new Date(iso));
export const whenUtc = (iso: string): string => `${full.format(new Date(iso))} UTC`;
export const onDay = (iso: string): string => day.format(new Date(iso));

export function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export const gateTime = (g: GateState): string | null =>
  g.startedAt && g.endedAt ? duration(Date.parse(g.endedAt) - Date.parse(g.startedAt)) : null;

export function size(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
}

export const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** One sentence that says where a run stands. */
export function standing(run: Run): string {
  const at = (Object.keys(GATE_NAME) as GateId[]).find((g) => run.gates[g].status !== 'passed');
  const name = at ? GATE_NAME[at].toLowerCase() : '';
  switch (run.status) {
    case 'released':
      if (run.evidence.preview?.proof || run.runner) return 'Passed every gate';
      return run.evidence.preview?.stoppedAt ? 'Released, preview stopped' : 'Released';
    case 'held':
      return `Held at ${name}`;
    case 'failed':
      return `Failed at ${name}`;
    case 'stopped':
      return `Stopped at ${name}`;
    case 'queued':
      return 'Waiting its turn';
    case 'running':
      return at ? `Now at ${name}` : 'Finishing';
  }
}

export function download(name: string, content: string, type = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Git calls the default branch HEAD. People do not. A full commit is already shown next to this. */
export const refName = (ref: string): string => (ref === 'HEAD' ? 'default branch' : /^[0-9a-f]{40}$/.test(ref) ? 'fixed commit' : ref);
