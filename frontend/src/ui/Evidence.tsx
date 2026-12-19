import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { checkExceptionDraft, checkVulnerabilities, countBySeverity, deniedComponents, type ExceptionDraft, type FindingDecision } from '../../../shared/policy.ts';
import { SEVERITIES, type GateId, type Policy, type PreviewProof, type Run } from '../../../shared/types.ts';
import { ApiError } from '../data/api.ts';
import { count, download, duration, onDay, size, whenUtc } from '../data/format.ts';
import { Board } from './Board.tsx';

export interface EvidenceProps {
  run: Run;
  gate: GateId;
  policy: Policy;
  /** Null when the reader may not decide. */
  onException: ((draft: ExceptionDraft) => Promise<void>) | null;
  /** Address of the picture that was taken of the preview. */
  screenshot?: string;
  onStop: (() => Promise<void>) | null;
  onSbom: (() => Promise<void>) | null;
}

export function Evidence(props: EvidenceProps) {
  const { run, gate } = props;
  const state = run.gates[gate];
  const lines = run.logs.filter((l) => l.gate === gate);
  if (state.status === 'waiting') {
    return <p className="none">The boat has not reached this gate. Its evidence shows up here when it does.</p>;
  }
  return (
    <>
      {state.reasons.length > 0 && gate !== 'vulnerabilities' ? (
        <div className="why">
          <Board status={state.status} size={24} />
          <div>
            <h3>{state.status === 'held' ? 'Why this gate is shut' : 'Why this gate failed'}</h3>
            <ul>
              {state.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
      <Body {...props} />
      {lines.length > 0 ? <Log lines={lines} live={state.status === 'running'} open={gate === 'build' || state.status !== 'passed'} /> : null}
    </>
  );
}

function Body(props: EvidenceProps) {
  const { run, gate } = props;
  const { plan, build, smoke, inventory, vulnerabilities, preview } = run.evidence;
  switch (gate) {
    case 'plan':
      return plan ? (
        <>
          <Facts items={plan.facts} />
          <h3>Dockerfile</h3>
          <div className="dockerfile">
            {plan.dockerfile.map((l, i) => (
              <div key={i}>
                <code>{l.code}</code>
                <span>{l.reason}</span>
              </div>
            ))}
          </div>
        </>
      ) : null;
    case 'build':
      return build ? (
        <Facts
          items={[
            { label: 'Image digest', value: build.imageDigest, mono: true },
            { label: 'Size', value: build.sizeBytes === null ? 'Not reported' : size(build.sizeBytes) },
          ]}
        />
      ) : null;
    case 'smoke':
      return smoke ? (
        <table className="sheet">
          <thead>
            <tr>
              <th scope="col">Check</th>
              <th scope="col">Expected</th>
              <th scope="col">Got</th>
              <th scope="col">Time</th>
            </tr>
          </thead>
          <tbody>
            {smoke.checks.map((c) => (
              <tr key={c.name}>
                <th scope="row">
                  <Board status={c.ok ? 'passed' : 'held'} size={16} /> {c.name}
                </th>
                <td>{c.expected}</td>
                <td className={c.ok ? '' : 'bad'}>{c.actual}</td>
                <td>{c.ms === null ? '' : duration(c.ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null;
    case 'inventory':
      return inventory ? <Inventory {...props} /> : null;
    case 'vulnerabilities':
      return vulnerabilities ? <Findings {...props} /> : null;
    case 'preview':
      if (!preview) return null;
      if (run.sample) {
        return <p className="none">A sample run has no preview to open. On your own server this is where its address is, with the hour it will be taken down.</p>;
      }
      if (preview.proof) return <Proof proof={preview.proof} screenshot={props.screenshot} />;
      return (
        <div className="preview">
          {preview.url ? (
            <>
              <a className="beam" href={preview.url} target="_blank" rel="noreferrer">
                Open the preview
              </a>
              <code>{preview.url}</code>
              <p>It is taken down on {whenUtc(preview.expiresAt)}.</p>
              {props.onStop ? <StopButton onStop={props.onStop} /> : null}
            </>
          ) : (
            <p className="none">The preview was stopped on {whenUtc(preview.stoppedAt ?? preview.expiresAt)}. The image and the record are kept.</p>
          )}
        </div>
      );
  }
}

/** A preview that ran on a borrowed machine. There is nothing left to open, and this says so. */
function Proof({ proof, screenshot }: { proof: PreviewProof; screenshot?: string }) {
  return (
    <div className="proof-kept">
      <p>
        There is no address to open. The preview ran on a GitHub machine that was erased when the job ended, and it was never reachable from outside. This is what it showed while it was
        up.
      </p>
      <Facts
        items={[
          { label: `GET ${proof.path}`, value: `${proof.status} in ${duration(proof.ms)}` },
          { label: 'Content type', value: proof.contentType ?? 'Not stated' },
          { label: 'Reported', value: whenUtc(proof.takenAt) },
        ]}
      />
      {proof.screenshot && screenshot ? <img src={screenshot} alt="The front page of the preview, as Chrome showed it on the GitHub machine" width={1200} height={750} loading="lazy" /> : null}
      {proof.text ? (
        <>
          <h3>Start of the answer</h3>
          <pre>
            <code>{proof.text}</code>
          </pre>
        </>
      ) : null}
    </div>
  );
}

function StopButton({ onStop }: { onStop: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="plain"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void onStop().finally(() => setBusy(false));
      }}
    >
      {busy ? 'Stopping' : 'Stop the preview now'}
    </button>
  );
}

function Facts({ items }: { items: { label: string; value: string; mono?: boolean }[] }) {
  return (
    <dl className="facts">
      {items.map((f) => (
        <div key={f.label}>
          <dt>{f.label}</dt>
          <dd className={f.mono ? 'mono' : ''}>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Log({ lines, live, open }: { lines: Run['logs']; live: boolean; open: boolean }) {
  const end = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const box = end.current;
    if (live && box && pinned.current) box.scrollTop = box.scrollHeight;
  }, [lines.length, live]);
  return (
    <details className="log" open={open}>
      <summary>Log, {count(lines.length, 'line')}</summary>
      <div
        ref={end}
        className="log-lines"
        tabIndex={0}
        role="log"
        aria-live="off"
        aria-label="Log"
        onScroll={(e) => {
          const b = e.currentTarget;
          pinned.current = b.scrollHeight - b.scrollTop - b.clientHeight < 24;
        }}
      >
        {lines.map((l, i) => (
          <div key={i}>
            <time>{l.at.slice(11, 19)}</time>
            <span>{l.text}</span>
          </div>
        ))}
      </div>
    </details>
  );
}

const SHOWN = 200;

function Inventory({ run, policy, onSbom }: EvidenceProps) {
  const inventory = run.evidence.inventory!;
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const deferred = useDeferredValue(query.trim().toLowerCase());
  const id = useId();
  const types = useMemo(() => {
    const n = new Map<string, number>();
    for (const c of inventory.components) n.set(c.type, (n.get(c.type) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]);
  }, [inventory]);
  const denied = useMemo(() => new Set(deniedComponents(inventory.components, policy)), [inventory, policy]);
  const rows = inventory.components.filter(
    (c) => (type === '' || c.type === type) && (deferred === '' || `${c.name}@${c.version} ${c.licence ?? ''}`.toLowerCase().includes(deferred)),
  );
  return (
    <>
      <Facts
        items={[
          { label: 'Components', value: inventory.components.length.toLocaleString('en-GB') },
          { label: 'Listed by', value: inventory.tool },
          { label: 'Inventory hash', value: inventory.hash, mono: true },
        ]}
      />
      <div className="filters">
        <div className="field grow">
          <label htmlFor={id}>Find a component or licence</label>
          <input id={id} type="search" value={query} autoComplete="off" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}t`}>Type</label>
          <select id={`${id}t`} value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option>
            {types.map(([t, n]) => (
              <option key={t} value={t}>
                {t} ({n})
              </option>
            ))}
          </select>
        </div>
        {onSbom ? (
          <button type="button" className="plain" onClick={() => void onSbom()}>
            Download SPDX file
          </button>
        ) : (
          <button type="button" className="plain" onClick={() => download(`${run.id}-components.json`, JSON.stringify(inventory.components, null, 2))}>
            Download the list
          </button>
        )}
      </div>
      <p className="tally" role="status">
        {count(rows.length, 'component')}
        {rows.length > SHOWN ? `, showing the first ${SHOWN}` : ''}
      </p>
      {rows.length > 0 ? (
        <div className="scroller" tabIndex={0} role="region" aria-label="Components">
          <table className="sheet components">
            <thead>
              <tr>
                <th scope="col">Component</th>
                <th scope="col">Version</th>
                <th scope="col">Type</th>
                <th scope="col">Licence</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, SHOWN).map((c) => (
                <tr key={`${c.type}${c.name}${c.version}`}>
                  <th scope="row">{c.name}</th>
                  <td>{c.version}</td>
                  <td>{c.type}</td>
                  <td className={denied.has(c) ? 'bad' : ''}>
                    {c.licence ?? 'Not stated'}
                    {denied.has(c) ? ', held by policy' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="none">No component matches. Clear the search to see all {inventory.components.length}.</p>
      )}
    </>
  );
}

function Findings({ run, policy, onException }: EvidenceProps) {
  const evidence = run.evidence.vulnerabilities!;
  const held = run.status === 'held';
  const verdict = useMemo(
    () => checkVulnerabilities(evidence, policy, run.exceptions, held ? new Date() : new Date(run.finishedAt ?? evidence.scannedAt)),
    [evidence, policy, run.exceptions, run.finishedAt, held],
  );
  const [editing, setEditing] = useState<string | null>(null);
  const counts = countBySeverity(evidence.findings);
  const blocking = verdict.decisions.filter((d) => d.decision === 'hold' || d.decision === 'needs-exception').length;
  const canDecide = onException !== null && held && run.gates.vulnerabilities.status === 'held';

  return (
    <>
      <div className="why">
        <Board status={run.gates.vulnerabilities.status} size={24} />
        <div>
          <h3>
            {run.gates.vulnerabilities.status === 'failed'
              ? 'The scan did not finish'
              : blocking > 0
                ? `${count(blocking, 'finding holds', 'findings hold')} this gate shut`
                : evidence.findings.length === 0
                  ? 'No known vulnerabilities'
                  : 'Every finding is allowed or recorded'}
          </h3>
          <p>
            {SEVERITIES.filter((s) => counts[s] > 0)
              .map((s) => `${counts[s]} ${s}`)
              .join(', ')
              .concat(evidence.findings.length > 0 ? '.' : 'The scanner looked at the image and matched nothing.')}
            {evidence.exploitedListDate
              ? ` Compared with the known exploited list of ${onDay(evidence.exploitedListDate)}.`
              : ' The known exploited list could not be reached, so that was not checked.'}
          </p>
        </div>
      </div>
      <ul className="findings">
        {verdict.decisions.map((d) => {
          const key = `${d.finding.id}|${d.finding.package}`;
          return (
            <li key={key} className={`f-${d.finding.severity}`}>
              <Severity level={d.finding.severity} />
              <div className="f-what">
                <strong>
                  {d.finding.package} {d.finding.installed}
                </strong>
                <span className="f-title">{d.finding.title}</span>
                <span className="f-ref">
                  {d.finding.url ? (
                    <a href={d.finding.url} target="_blank" rel="noreferrer">
                      {d.finding.id}
                    </a>
                  ) : (
                    d.finding.id
                  )}
                  {d.finding.exploited ? <b> Known to be exploited</b> : null}
                </span>
              </div>
              <div className="f-fix">
                {d.finding.fixed ? (
                  <>
                    Fixed in <strong>{d.finding.fixed}</strong>
                  </>
                ) : (
                  'No fix yet'
                )}
              </div>
              <div className="f-decision">
                <Decision d={d} />
                {canDecide && d.decision === 'needs-exception' && editing !== key ? (
                  <button type="button" className="beam small" onClick={() => setEditing(key)}>
                    Allow for now
                  </button>
                ) : null}
              </div>
              {editing === key && onException && d.decision === 'needs-exception' ? (
                <ExceptionForm d={d} policy={policy} onCancel={() => setEditing(null)} onSubmit={onException} />
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Severity({ level }: { level: FindingDecision['finding']['severity'] }) {
  const bars = { critical: 4, high: 3, medium: 2, low: 1, unknown: 0 }[level];
  return (
    <span className={`severity s-${level}`}>
      <svg width="22" height="16" viewBox="0 0 22 16" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <rect key={i} x={i * 5.5 + 0.75} y={12 - i * 3.6} width="4" height={3.2 + i * 3.6} fill={i < bars ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1" />
        ))}
      </svg>
      {level.charAt(0).toUpperCase() + level.slice(1)}
    </span>
  );
}

function Decision({ d }: { d: FindingDecision }) {
  if (d.decision === 'exception' && d.exception) {
    return (
      <span>
        <strong>Exception until {onDay(d.exception.expiresAt)}</strong>
        <br />
        {d.exception.approvedBy}: {d.exception.reason}
      </span>
    );
  }
  return <span className={d.decision === 'recorded' ? '' : 'bad'}>{d.why}</span>;
}

function ExceptionForm({
  d,
  policy,
  onCancel,
  onSubmit,
}: {
  d: FindingDecision;
  policy: Policy;
  onCancel: () => void;
  onSubmit: (draft: ExceptionDraft) => Promise<void>;
}) {
  const id = useId();
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const [draft, setDraft] = useState<ExceptionDraft>(() => ({
    vulnerability: d.finding.id,
    package: d.finding.package,
    reason: '',
    approvedBy: '',
    expiresOn: day(Math.min(14, policy.maxExceptionDays)),
  }));
  const [errors, setErrors] = useState<Partial<Record<keyof ExceptionDraft, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLTextAreaElement>(null);
  useEffect(() => first.current?.focus(), []);

  const submit = async () => {
    const found = checkExceptionDraft(draft, d.finding, policy, new Date());
    setErrors(found);
    const [bad] = Object.keys(found);
    if (bad) {
      document.getElementById(`${id}${bad}`)?.focus();
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await onSubmit(draft);
    } catch (error) {
      if (error instanceof ApiError) setErrors(error.fields);
      setFailure(error instanceof Error ? error.message : 'The exception was not saved.');
      setBusy(false);
    }
  };
  const field = (name: 'reason' | 'approvedBy' | 'expiresOn') => ({
    id: `${id}${name}`,
    value: draft[name],
    'aria-invalid': Boolean(errors[name]),
    'aria-describedby': errors[name] ? `${id}${name}e` : undefined,
    onChange: (e: { target: { value: string } }) => {
      setDraft({ ...draft, [name]: e.target.value });
      if (errors[name]) setErrors({ ...errors, [name]: undefined });
    },
  });
  const note = (name: 'reason' | 'approvedBy' | 'expiresOn') =>
    errors[name] ? (
      <span className="field-error" id={`${id}${name}e`}>
        {errors[name]}
      </span>
    ) : null;

  return (
    <form
      className="exception"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="field wide">
        <label htmlFor={`${id}reason`}>Why is it safe to ship {d.finding.package} for now?</label>
        <textarea ref={first} rows={2} maxLength={500} {...field('reason')} />
        {note('reason')}
      </div>
      <div className="field">
        <label htmlFor={`${id}approvedBy`}>Your name</label>
        <input type="text" autoComplete="name" maxLength={80} {...field('approvedBy')} />
        {note('approvedBy')}
      </div>
      <div className="field">
        <label htmlFor={`${id}expiresOn`}>Allow until</label>
        <input type="date" min={day(0)} max={day(policy.maxExceptionDays)} {...field('expiresOn')} />
        {note('expiresOn')}
      </div>
      <div className="form-actions">
        <button type="submit" className="beam small" disabled={busy}>
          {busy ? 'Saving' : 'Save exception'}
        </button>
        <button type="button" className="plain" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <p className="hint">This goes on the signed release record with your name.</p>
      {failure ? (
        <p className="field-error" role="alert">
          {failure}
        </p>
      ) : null}
    </form>
  );
}
