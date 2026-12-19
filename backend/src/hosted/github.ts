import type { RunRequest } from '../../../shared/validate.ts';
import { RequestError } from '../errors.ts';
import type { HostedConfig } from './config.ts';

/** The few calls to GitHub's API. The token stays in here and is never part of an error. */
export class GitHub {
  private readonly config: HostedConfig['github'];

  constructor(config: HostedConfig['github']) {
    this.config = config;
  }

  private call(path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
    return fetch(`${this.config.api}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${this.config.token}`,
        'user-agent': 'autodeploy-hosted',
        'x-github-api-version': '2026-03-10',
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  }

  /** Starts the workflow and returns the id of the new run, which the job later has to prove. */
  async dispatch(runId: string, publicUrl: string): Promise<bigint> {
    const { repository, workflow, branch } = this.config;
    const response = await this.call(`/repos/${repository}/actions/workflows/${workflow}/dispatches`, {
      method: 'POST',
      body: { ref: branch, inputs: { run_id: runId, api_url: publicUrl } },
    });
    const body = (await response.json().catch(() => null)) as { workflow_run_id?: unknown } | null;
    if (!response.ok) throw new Error(`GitHub answered ${response.status} when asked to start the job.`);
    if (!Number.isSafeInteger(body?.workflow_run_id)) throw new Error('GitHub did not say which job it started.');
    return BigInt(body!.workflow_run_id as number);
  }

  /** Best effort. The workflow also has its own time limit. */
  async cancel(githubRunId: bigint): Promise<boolean> {
    try {
      const response = await this.call(`/repos/${this.config.repository}/actions/runs/${githubRunId}/cancel`, { method: 'POST' });
      await response.body?.cancel();
      return response.status === 202;
    } catch {
      return false;
    }
  }

  /** Turns a branch or tag into one commit, and refuses what should not be built here. */
  async resolve(request: RunRequest, maxMegabytes: number): Promise<string> {
    const { owner, name } = request.repo;
    const wrong = (message: string, field = 'repoUrl') => new RequestError(400, 'Check the highlighted fields.', { [field]: message });
    const ask = async (path: string) => {
      try {
        return await this.call(path);
      } catch {
        // Renamed repositories answer with a redirect, which is refused above.
        throw new RequestError(502, 'GitHub did not answer, or the repository has moved. Check the address and try again.');
      }
    };
    const repo = await ask(`/repos/${owner}/${name}`);
    if (repo.status === 404) throw wrong('This repository does not exist, or it is private.');
    if (!repo.ok) throw new RequestError(502, `GitHub answered ${repo.status} when asked about this repository.`);
    const about = (await repo.json()) as { private?: unknown; visibility?: unknown; size?: unknown };
    if (about.private !== false || about.visibility !== 'public') throw wrong('Only public repositories can be built.');
    if (typeof about.size !== 'number' || about.size > maxMegabytes * 1024) throw wrong(`This repository is larger than ${maxMegabytes} MB.`);
    const commit = await ask(`/repos/${owner}/${name}/commits/${encodeURIComponent(request.ref)}`);
    if (commit.status === 404 || commit.status === 409 || commit.status === 422) throw wrong(`There is no branch, tag or commit called "${request.ref}" in this repository.`, 'ref');
    if (!commit.ok) throw new RequestError(502, `GitHub answered ${commit.status} when asked for the commit.`);
    const { sha } = (await commit.json()) as { sha?: unknown };
    if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw new RequestError(502, 'GitHub did not name a commit.');
    return sha;
  }
}
