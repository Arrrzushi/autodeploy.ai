import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { buildRecord, fromBase64, toBase64, verifyRecord, type Check } from '../../../shared/record.ts';
import { DEFAULT_POLICY } from '../../../shared/policy.ts';
import type { ReleaseRecord } from '../../../shared/types.ts';
import { count, whenUtc } from '../data/format.ts';
import { signSample, type Issued } from '../data/signing.ts';
import { deriveRun } from '../sample/derive.ts';
import { RECORDINGS } from '../sample/recordings.ts';
import { Board } from './Board.tsx';

const RECORDING = RECORDINGS[0]!;

/** Flips the first digit of the commit inside the signed payload. */
function alter({ signed, publicKey }: Issued, commit: string): Issued {
  const text = new TextDecoder().decode(fromBase64(signed.payload));
  const other = commit.startsWith('0') ? '1' : '0';
  const changed = text.replace(`"commit":"${commit}"`, `"commit":"${other}${commit.slice(1)}"`);
  return { publicKey, signed: { ...signed, payload: toBase64(new TextEncoder().encode(changed)) } };
}

export function RecordSample() {
  const [state, setState] = useState<{ record: ReleaseRecord; issued: Issued } | null>(null);
  const [failed, setFailed] = useState(false);
  const [altered, setAltered] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);

  useEffect(() => {
    let live = true;
    const run = deriveRun(RECORDING, DEFAULT_POLICY, [], new Date());
    const record = buildRecord(run, DEFAULT_POLICY, new Date(run.finishedAt ?? run.createdAt));
    signSample(record).then(
      (issued) => live && setState({ record, issued }),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);

  if (failed) return <p className="none">This browser cannot make Ed25519 signatures, so the sample cannot be shown here.</p>;
  if (!state) return <div className="slip" aria-busy="true" />;
  const { record, issued } = state;
  const commit = altered ? `${record.commit.startsWith('0') ? '1' : '0'}${record.commit.slice(1)}` : record.commit;

  const verify = async (change: boolean) => {
    const target = change ? alter(issued, record.commit) : issued;
    setCheck(await verifyRecord(target.signed, target.publicKey));
  };

  return (
    <div className="slip">
      <div className="slip-head">
        <h3>Release record</h3>
        <span>Sample</span>
      </div>
      <dl>
        <div>
          <dt>Repository</dt>
          <dd>tidetable, branch main</dd>
        </div>
        <div>
          <dt>Commit</dt>
          <dd className={`mono ${altered ? 'changed' : ''}`}>
            <mark>{commit.slice(0, 1)}</mark>
            {commit.slice(1, 24)}
          </dd>
        </div>
        <div>
          <dt>Released</dt>
          <dd>{whenUtc(record.releasedAt)}</dd>
        </div>
        <div>
          <dt>Inventory</dt>
          <dd>{count(record.inventory.components, 'component')}</dd>
        </div>
        <div>
          <dt>Signature</dt>
          <dd className="mono">{issued.signed.signatures[0]!.sig.slice(0, 28)}</dd>
        </div>
      </dl>
      <div className="slip-actions">
        <button type="button" className="beam small" onClick={() => void verify(altered)}>
          Check signature
        </button>
        <button
          type="button"
          className="plain"
          onClick={() => {
            setAltered(!altered);
            setCheck(null);
          }}
        >
          {altered ? 'Undo the change' : 'Change one character'}
        </button>
      </div>
      <p className="slip-result" role="status">
        {check ? (
          <>
            <Board status={check.ok ? 'passed' : 'held'} />
            {check.ok ? 'The signature matches this record.' : check.reason}
          </>
        ) : altered ? (
          'The first character of the commit is different now. Check it.'
        ) : (
          'Not checked yet.'
        )}
      </p>
      <Link to={`/runs/${RECORDING.id}/record`}>Open the full record</Link>
    </div>
  );
}
