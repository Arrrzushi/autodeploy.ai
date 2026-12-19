import { useId, useState } from 'react';
import { DEFAULT_POLICY, checkInventory, checkVulnerabilities } from '../../../shared/policy.ts';
import { SEVERITIES, type Policy, type Run, type Severity, type SeverityRule } from '../../../shared/types.ts';
import { checkPolicy } from '../../../shared/validate.ts';
import { count } from '../data/format.ts';
import { usePolicyRuns, useSession } from '../data/session.tsx';
import { Board } from '../ui/Board.tsx';
import { Page } from '../ui/Shell.tsx';

const RULES: [SeverityRule, string][] = [
  ['hold', 'hold the boat, no exceptions'],
  ['exception', 'ask for a reason and an end date'],
  ['record', 'let it through, on the record'],
];
const INTRO: Record<Severity, string> = {
  critical: 'When a finding is critical,',
  high: 'When a finding is high,',
  medium: 'When a finding is medium,',
  low: 'When a finding is low,',
  unknown: 'When a finding has no rating,',
};

export default function PolicyPage() {
  const { api, mayDecide, policy, savePolicy, sampleExceptions, resetSample } = useSession();
  const [edit, setEdit] = useState<{ base: Policy; draft: Policy } | null>(null);
  const [licence, setLicence] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  // Edits belong to the policy they started from. If that changes, start again.
  const draft = edit?.base === policy ? edit.draft : policy;
  const changed = JSON.stringify(draft) !== JSON.stringify(policy);
  const change = (part: Partial<Policy>) => {
    setEdit({ base: policy, draft: { ...draft, ...part } });
    setMessage(null);
  };
  const { data: runs } = usePolicyRuns();

  const addLicence = () => {
    const name = licence.trim();
    if (name === '') return;
    const next = [...new Set([...draft.deniedLicences, name])];
    const result = checkPolicy({ ...draft, deniedLicences: next });
    if (!result.ok) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    change({ deniedLicences: next });
    setLicence('');
  };

  const save = async () => {
    const result = checkPolicy(draft);
    if (!result.ok) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    setBusy(true);
    try {
      await savePolicy(result.value);
      setMessage({ ok: true, text: api ? 'Policy saved. Held runs can be checked again.' : 'Policy saved in this browser.' });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : 'The policy was not saved.' });
    }
    setBusy(false);
  };

  return (
    <Page
      title="Policy"
      lead={!mayDecide ? 'These rules decide which gates open on this site. Change them to see what would happen. Only the owner can save.' : api ? 'These rules decide which gates open on this server.' : 'These rules decide which gates open. In sample mode they apply to the sample runs and stay in this browser.'}
    >
      <div className="policy">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (mayDecide) void save();
          }}
        >
          <section>
            <h2>Vulnerabilities</h2>
            {SEVERITIES.map((s) => (
              <p className="sentence" key={s}>
                <label htmlFor={`${id}${s}`}>{INTRO[s]}</label>
                <select id={`${id}${s}`} value={draft.severities[s]} onChange={(e) => change({ severities: { ...draft.severities, [s]: e.target.value as SeverityRule } })}>
                  {RULES.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </p>
            ))}
            <p className="sentence">
              <label htmlFor={`${id}x`}>When attackers are known to use it,</label>
              <select id={`${id}x`} value={draft.exploited} onChange={(e) => change({ exploited: e.target.value as Policy['exploited'] })}>
                <option value="hold">hold the boat, whatever the rating</option>
                <option value="follow">follow the rule for its rating</option>
              </select>
            </p>
            <p className="sentence">
              <label htmlFor={`${id}f`}>When no fix has been published,</label>
              <select id={`${id}f`} value={draft.unfixed} onChange={(e) => change({ unfixed: e.target.value as Policy['unfixed'] })}>
                <option value="follow">follow the rule for its rating</option>
                <option value="record">let it through, on the record</option>
              </select>
            </p>
          </section>
          <section>
            <h2>Exceptions</h2>
            <p className="sentence">
              <label htmlFor={`${id}d`}>An exception lasts at most</label>
              <input
                id={`${id}d`}
                type="number"
                inputMode="numeric"
                min={1}
                max={365}
                value={Number.isNaN(draft.maxExceptionDays) ? '' : draft.maxExceptionDays}
                onChange={(e) => change({ maxExceptionDays: e.target.valueAsNumber })}
              />
              <span>days.</span>
            </p>
          </section>
          <section>
            <h2>Licences</h2>
            <p>Hold the inventory gate when a component comes only under one of these.</p>
            <ul className="licences">
              {draft.deniedLicences.map((l) => (
                <li key={l}>
                  {l}
                  <button type="button" aria-label={`Remove ${l}`} onClick={() => change({ deniedLicences: draft.deniedLicences.filter((x) => x !== l) })}>
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="2" />
                    </svg>
                  </button>
                </li>
              ))}
              {draft.deniedLicences.length === 0 ? <li className="none">No licence is held.</li> : null}
            </ul>
            <div className="add-licence">
              <div className="field grow">
                <label htmlFor={`${id}l`}>Add a licence by its SPDX name</label>
                <input
                  id={`${id}l`}
                  type="text"
                  value={licence}
                  placeholder="GPL-3.0-only"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setLicence(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addLicence();
                    }
                  }}
                />
              </div>
              <button type="button" className="plain" onClick={addLicence}>
                Add licence
              </button>
            </div>
          </section>
          <div className="save-bar">
            {mayDecide ? (
              <button type="submit" className="beam" disabled={!changed || busy}>
                {busy ? 'Saving' : 'Save policy'}
              </button>
            ) : null}
            {changed ? (
              <button
                type="button"
                className="plain"
                onClick={() => {
                  setEdit(null);
                  setMessage(null);
                }}
              >
                Undo changes
              </button>
            ) : null}
            <button type="button" className="plain" disabled={JSON.stringify(draft) === JSON.stringify(DEFAULT_POLICY)} onClick={() => change(DEFAULT_POLICY)}>
              Use the default rules
            </button>
            <p role="status" className={message && !message.ok ? 'field-error' : ''}>
              {message?.text ?? ''}
            </p>
          </div>
        </form>
        <aside className="effects" aria-live="polite">
          <h2>{changed ? 'What this change would do' : 'What these rules do'}</h2>
          <p>{changed ? `${mayDecide ? 'Nothing is saved yet. These are your' : 'Nothing is saved. These are the'} recent runs, judged by the new rules.` : `${mayDecide ? 'Your' : 'The'} recent runs, judged by the rules on the left.`}</p>
          <ul>
            {(runs ?? [])
              .filter((r) => r.evidence.smoke)
              .slice(0, 8)
              .map((run) => (
                <Effect key={run.id} run={run} before={policy} after={draft} />
              ))}
          </ul>
          {runs?.length === 0 ? <p className="none">There are no runs to try the rules on yet.</p> : null}
          {!api && (Object.keys(sampleExceptions).length > 0 || JSON.stringify(policy) !== JSON.stringify(DEFAULT_POLICY)) ? (
            <button
              type="button"
              className="plain"
              onClick={() => {
                resetSample();
                setEdit(null);
                setMessage({ ok: true, text: 'The sample is back to how it started.' });
              }}
            >
              Reset the sample policy and exceptions
            </button>
          ) : null}
        </aside>
      </div>
    </Page>
  );
}

function outcome(run: Run, policy: Policy): { status: 'passed' | 'held'; text: string } {
  if (run.gates.smoke.status !== 'passed') return { status: 'held', text: 'Held at smoke test. The policy does not change that.' };
  if (run.evidence.inventory) {
    const inventory = checkInventory(run.evidence.inventory, policy);
    if (!inventory.pass) return { status: 'held', text: `Held at inventory by ${count(inventory.reasons.length, 'licence')}` };
  }
  if (!run.evidence.vulnerabilities) {
    // Held earlier, so it was never scanned. There is nothing to judge.
    return run.evidence.inventory ? { status: 'passed', text: 'Passes inventory. Not scanned yet.' } : { status: 'held', text: 'Did not get as far as the policy.' };
  }
  const verdict = checkVulnerabilities(run.evidence.vulnerabilities, policy, run.exceptions, new Date(run.finishedAt ?? run.evidence.vulnerabilities.scannedAt));
  return verdict.pass
    ? { status: 'passed', text: 'Let through' }
    : { status: 'held', text: `Held by ${count(verdict.reasons.length, 'finding')}` };
}

function Effect({ run, before, after }: { run: Run; before: Policy; after: Policy }) {
  const now = outcome(run, before);
  const next = outcome(run, after);
  const differs = now.text !== next.text;
  return (
    <li className={differs ? 'differs' : ''}>
      <Board status={next.status} size={22} />
      <div>
        <strong>{run.subject ?? run.repoName}</strong>
        <span>
          {next.text}
          {differs ? `. With the saved rules: ${now.text.charAt(0).toLowerCase()}${now.text.slice(1)}` : ''}
        </span>
      </div>
    </li>
  );
}
