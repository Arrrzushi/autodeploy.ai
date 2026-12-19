import { useDeferredValue, useId, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { count, refName, standing, when } from '../data/format.ts';
import { searchRuns } from '../data/search.ts';
import { useRuns, useSession } from '../data/session.tsx';
import { Board } from '../ui/Board.tsx';
import { Page, Problem, SampleNote, Waiting } from '../ui/Shell.tsx';
import { Stair } from '../ui/Stair.tsx';

type Filter = 'all' | 'held' | 'released';
const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['held', 'Held or failed'],
  ['released', 'Released'],
];

export default function Runs() {
  const { api } = useSession();
  const [query, setQuery] = useState('');
  const { data, error, reload } = useRuns(query);
  const [filter, setFilter] = useState<Filter>('all');
  const deferred = useDeferredValue(query);
  const id = useId();
  const hits = useMemo(
    () =>
      searchRuns(data ?? [], deferred).filter(({ run }) =>
        filter === 'all' ? true : filter === 'released' ? run.status === 'released' : ['held', 'failed', 'stopped'].includes(run.status),
      ),
    [data, deferred, filter],
  );

  return (
    <Page
      title="Runs"
      aside={
        <Link className="beam" to="/new">
          New deploy
        </Link>
      }
    >
      {api ? null : <SampleNote many />}
      {error && !data ? (
        <Problem
          title="The runs could not be loaded"
          action={
            <button type="button" className="beam small" onClick={reload}>
              Try again
            </button>
          }
        >
          {error}
        </Problem>
      ) : null}
      {!data && !error ? <Waiting what="runs" /> : null}
      {data && data.length === 0 && query.trim() === '' ? (
        <div className="empty">
          <h2>No runs yet</h2>
          <p>Point Autodeploy at a repository and its first run shows up here.</p>
          <Link className="beam" to="/new">
            New deploy
          </Link>
        </div>
      ) : null}
      {data && (data.length > 0 || query.trim() !== '') ? (
        <>
          <div className="filters">
            <div className="field grow">
              <label htmlFor={id}>Search runs, components and vulnerabilities</label>
              <input id={id} type="search" value={query} placeholder="lodash@4.17.21" autoComplete="off" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <fieldset className="segments">
              <legend>Show</legend>
              {FILTERS.map(([value, label]) => (
                <label key={value}>
                  <input type="radio" name="filter" checked={filter === value} onChange={() => setFilter(value)} />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
          </div>
          <p className="tally" role="status">
            {count(hits.length, 'run')}
            {deferred.trim() && hits.some((h) => h.components.length > 0) ? ` with a component that matches "${deferred.trim()}"` : ''}
          </p>
          {error ? <p className="stale">This list may be out of date. {error}</p> : null}
          <ul className="runs">
            {hits.map(({ run, components }) => (
              <li key={run.id}>
                <Link to={`/runs/${run.id}`} aria-label={`${run.subject ?? run.repoName}, ${standing(run)}`}>
                  <Stair run={run} />
                  <span className="run-name">
                    <strong>{run.subject ?? (run.finishedAt ? 'The commit could not be fetched' : 'Fetching the commit')}</strong>
                    <span>
                      {run.repoName}, {refName(run.ref)}
                      {run.commit ? (
                        <>
                          {' at '}
                          <code>{run.commit.slice(0, 7)}</code>
                        </>
                      ) : null}
                    </span>
                    {components.length > 0 ? (
                      <span className="match">
                        Contains {components.slice(0, 3).map((c) => `${c.name} ${c.version}`).join(', ')}
                        {components.length > 3 ? ` and ${components.length - 3} more` : ''}
                      </span>
                    ) : null}
                  </span>
                  <span className="run-state">
                    <Board status={run.status} /> {standing(run)}
                  </span>
                  <time dateTime={run.createdAt}>{when(run.createdAt)}</time>
                </Link>
              </li>
            ))}
          </ul>
          {hits.length === 0 ? (
            <div className="empty">
              <h2>Nothing matches</h2>
              <p>Search by repository, commit, component name, name@version or CVE number.</p>
              <button
                type="button"
                className="beam small"
                onClick={() => {
                  setQuery('');
                  setFilter('all');
                }}
              >
                Show all runs
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </Page>
  );
}
