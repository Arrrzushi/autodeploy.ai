import type { Component, Run } from '../../../shared/types.ts';

export interface Hit {
  run: Run;
  /** Components that matched. Empty when the run itself matched. */
  components: Component[];
}

/**
 * Finds runs by repository, commit or message, by a component they contain
 * ("lodash" or "lodash@4.17.21"), or by a vulnerability id.
 */
export function searchRuns(runs: readonly Run[], query: string): Hit[] {
  const q = query.trim().toLowerCase();
  if (q === '') return runs.map((run) => ({ run, components: [] }));
  const cut = q.lastIndexOf('@');
  const name = cut > 0 ? q.slice(0, cut) : q;
  const version = cut > 0 ? q.slice(cut + 1) : '';
  const hits: Hit[] = [];
  for (const run of runs) {
    const inventory = run.evidence.inventory?.components ?? [];
    const affected = new Set(
      (run.evidence.vulnerabilities?.findings ?? []).filter((f) => f.id.toLowerCase() === q).map((f) => `${f.package}@${f.installed}`),
    );
    const components = inventory.filter((c) => {
      const own = c.name.toLowerCase();
      const named = version ? own === name && c.version.toLowerCase().startsWith(version) : own.includes(name);
      return named || affected.has(`${c.name}@${c.version}`);
    });
    components.sort((a, b) => Number(b.name.toLowerCase() === name) - Number(a.name.toLowerCase() === name));
    const text = [run.repoName, run.subject, run.commit, run.ref, run.id].join(' ').toLowerCase();
    if (components.length > 0 || text.includes(q)) hits.push({ run, components });
  }
  return hits;
}
