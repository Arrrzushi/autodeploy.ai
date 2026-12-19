import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { countBySeverity } from '../../../shared/policy.ts';
import { buildRecord, inventoryHash, readRecord, verifyRecord, type Check } from '../../../shared/record.ts';
import { SEVERITIES, type ReleaseRecord } from '../../../shared/types.ts';
import { count, download, duration, GATE_NAME, onDay, refName, whenUtc } from '../data/format.ts';
import { signSample, type Issued } from '../data/signing.ts';
import { useSession, type Session } from '../data/session.tsx';
import { deriveRun } from '../sample/derive.ts';
import { RECORDINGS } from '../sample/recordings.ts';
import { Board } from '../ui/Board.tsx';
import { Problem, useTitle, Waiting } from '../ui/Shell.tsx';

type State = { kind: 'loading' } | { kind: 'none'; text: string } | { kind: 'ready'; issued: Issued; record: ReleaseRecord; inventoryMatches: boolean };

async function fetchRecord(id: string, session: Session): Promise<State> {
  const recording = RECORDINGS.find((r) => r.id === id);
  if (recording) {
    const run = deriveRun(recording, session.policy, session.sampleExceptions[id] ?? [], new Date());
    if (run.status !== 'released') {
      return { kind: 'none', text: 'This run is still held. Only a run that passed every gate gets a release record.' };
    }
    const record = buildRecord(run, session.policy, new Date(run.finishedAt!));
    const matches = (await inventoryHash(recording.components)) === record.inventory.hash;
    return { kind: 'ready', issued: await signSample(record), record, inventoryMatches: matches };
  }
  if (!session.api || session.link.state !== 'connected') {
    return { kind: 'none', text: 'It may belong to a server this page is not connected to.' };
  }
  const [signed, run] = await Promise.all([session.api.record(id), session.api.run(id)]);
  const record = readRecord(signed);
  const matches = (await inventoryHash(run.evidence.inventory?.components ?? [])) === record.inventory.hash;
  return { kind: 'ready', issued: { signed, publicKey: session.link.status.key.publicKey }, record, inventoryMatches: matches };
}

export default function RecordPage() {
  const { id = '' } = useParams();
  const session = useSession();
  useTitle('Release record');
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [check, setCheck] = useState<Check | null>(null);
  const connecting = session.link.state === 'connecting';

  useEffect(() => {
    if (connecting) return;
    let live = true;
    fetchRecord(id, session).then(
      (next) => live && setState(next),
      (error: unknown) => live && setState({ kind: 'none', text: error instanceof Error ? error.message : 'The record could not be read.' }),
    );
    return () => {
      live = false;
    };
  }, [id, session, connecting]);

  if (state.kind === 'loading') {
    return (
      <div className="page">
        <Waiting what="the record" />
      </div>
    );
  }
  if (state.kind === 'none') {
    return (
      <div className="page">
        <Problem
          title="No release record"
          action={
            <Link className="beam" to={`/runs/${id}`}>
              Go to the run
            </Link>
          }
        >
          {state.text}
        </Problem>
      </div>
    );
  }
  const { issued, record, inventoryMatches } = state;
  const counts = countBySeverity(record.findings);
  const signature = issued.signed.signatures[0]!;

  return (
    <div className="record-page">
      <div className="record-tools">
        <Link to={`/runs/${id}`}>Back to the run</Link>
        <button type="button" className="beam small" onClick={() => void verifyRecord(issued.signed, issued.publicKey).then(setCheck)}>
          Check signature
        </button>
        <button type="button" className="plain" onClick={() => window.print()}>
          Print
        </button>
        <button type="button" className="plain" onClick={() => download(`release-${id}.dsse.json`, JSON.stringify({ ...issued.signed, publicKey: issued.publicKey }, null, 2))}>
          Download signed file
        </button>
        <p role="status">
          {check ? (
            <>
              <Board status={check.ok && inventoryMatches ? 'passed' : 'held'} />
              {!check.ok ? check.reason : inventoryMatches ? 'Signature and inventory hash both match.' : 'The signature matches, but the stored inventory has changed since.'}
            </>
          ) : null}
        </p>
      </div>
      <article className="record">
        <header>
          <h1>Release record</h1>
          {record.sample ? <p className="sample-stamp">Sample, not a real release</p> : null}
        </header>
        <dl className="record-main">
          <Row label="Repository">{record.sample ? 'tidetable, a sample repository' : record.repoUrl}</Row>
          <Row label="Branch or tag">{refName(record.ref)}</Row>
          <Row label="Commit" mono>
            {record.commit}
          </Row>
          <Row label="Released">{whenUtc(record.releasedAt)}</Row>
          <Row label="Image digest" mono>
            {record.image.digest}
          </Row>
          {record.reportedBy ? (
            <Row label="Gates run by">
              <a href={record.reportedBy.url} target="_blank" rel="noreferrer">
                {record.reportedBy.url}
              </a>
              <code>workflow at {record.reportedBy.workflowCommit}</code>
            </Row>
          ) : null}
          <Row label="Inventory">
            {count(record.inventory.components, 'component')}, {record.inventory.tool}
            <code>{record.inventory.hash}</code>
          </Row>
        </dl>
        <section>
          <h2>Gates</h2>
          <ul className="record-gates">
            {record.gates.map((g) => (
              <li key={g.id}>
                <Board status="passed" size={14} />
                <span>{GATE_NAME[g.id]}</span>
                <span>{duration(Date.parse(g.endedAt) - Date.parse(g.startedAt))}</span>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h2>Findings</h2>
          <p>
            {record.findings.length === 0
              ? 'No known vulnerabilities at the time of the scan.'
              : `${SEVERITIES.filter((s) => counts[s] > 0)
                  .map((s) => `${counts[s]} ${s}`)
                  .join(', ')}.`}{' '}
            {record.scan.tool}, {whenUtc(record.scan.scannedAt)}.{' '}
            {record.scan.exploitedListDate ? `Known exploited list of ${onDay(record.scan.exploitedListDate)}.` : 'The known exploited list was not checked.'}
          </p>
          {record.findings.length > 0 ? (
            <table className="sheet">
              <thead>
                <tr>
                  <th scope="col">Component</th>
                  <th scope="col">Vulnerability</th>
                  <th scope="col">Rating</th>
                  <th scope="col">Fixed in</th>
                  <th scope="col">Decision</th>
                </tr>
              </thead>
              <tbody>
                {record.findings.map((f) => (
                  <tr key={`${f.id}${f.package}`}>
                    <th scope="row">
                      {f.package} {f.installed}
                    </th>
                    <td>{f.id}</td>
                    <td>{f.severity}</td>
                    <td>{f.fixed ?? 'No fix'}</td>
                    <td>{f.decision === 'exception' ? 'Exception' : 'Recorded'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </section>
        <section>
          <h2>Exceptions</h2>
          {record.exceptions.length === 0 ? (
            <p>None were needed.</p>
          ) : (
            <ul className="record-exceptions">
              {record.exceptions.map((e) => (
                <li key={e.id}>
                  <strong>
                    {e.vulnerability} in {e.package}, until {onDay(e.expiresAt)}
                  </strong>
                  <p>{e.reason}</p>
                  <p>
                    Approved by {e.approvedBy} on {whenUtc(e.approvedAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
        <footer>
          <h2>Signature</h2>
          <p>
            {record.sample
              ? 'Signed in this browser with a key that is thrown away when the tab closes. A server signs with a key it keeps.'
              : record.reportedBy
                ? 'Signed by this site, which did not run the gates itself. A GitHub Actions job built, started and scanned the image and reported what it found. This site checked which job sent the report, applied the policy to it and signed the result. Someone who takes over that job can report false evidence, and the signature would not show it. Nothing was deployed.'
                : 'Signed by the server that ran the gates. Check it against the public key below. Names are written as they were typed.'}
          </p>
          <dl>
            <Row label="Method">Ed25519 in a DSSE envelope</Row>
            <Row label="Key" mono>
              {signature.keyid}
            </Row>
            <Row label="Signature" mono>
              {signature.sig}
            </Row>
            <Row label="Public key" mono>
              {issued.publicKey}
            </Row>
          </dl>
        </footer>
      </article>
    </div>
  );
}

function Row({ label, mono, children }: { label: string; mono?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={mono ? 'mono' : ''}>{children}</dd>
    </div>
  );
}
