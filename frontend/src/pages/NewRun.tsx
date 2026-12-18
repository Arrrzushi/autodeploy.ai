import { useId, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { checkRunRequest, type RunRequestErrors } from '../../../shared/validate.ts';
import { ApiError, type NewRun as Request, type ServerStatus } from '../data/api.ts';
import { useSession } from '../data/session.tsx';
import { RECORDINGS } from '../sample/recordings.ts';
import { Board } from '../ui/Board.tsx';
import { Page } from '../ui/Shell.tsx';

export default function NewRun() {
  const { link } = useSession();
  return (
    <Page
      title="New deploy"
      lead={
        link.state === 'connected'
          ? 'Give a public GitHub repository. The rest can come from the repository itself.'
          : 'Building needs a server with Docker, Syft and Trivy. Connect yours, or run the sample to see every gate work.'
      }
    >
      {link.state === 'connected' ? (
        <div className="new">
          <DeployForm />
          <ServerPanel status={link.status} />
        </div>
      ) : (
        <div className="new">
          <Connect />
          <SampleStart />
        </div>
      )}
    </Page>
  );
}

const TOOL_USE = {
  git: ['Git', 'fetch the commit'],
  docker: ['Docker', 'build, smoke test and preview'],
  syft: ['Syft', 'list the components'],
  trivy: ['Trivy', 'find known vulnerabilities'],
} as const;

function ServerPanel({ status }: { status: ServerStatus }) {
  const { link, disconnect } = useSession();
  const missing = Object.values(status.tools).filter((v) => v === null).length;
  return (
    <aside className="server">
      <h2>Your server</h2>
      {link.state === 'connected' ? <p className="mono">{link.address.url}</p> : null}
      <ul>
        {(Object.keys(TOOL_USE) as (keyof typeof TOOL_USE)[]).map((t) => (
          <li key={t}>
            <Board status={status.tools[t] ? 'passed' : 'held'} size={16} />
            <span>
              <strong>{TOOL_USE[t][0]}</strong> {status.tools[t] ?? 'not found'}
            </span>
            <span>{TOOL_USE[t][1]}</span>
          </li>
        ))}
      </ul>
      {missing > 0 ? <p className="bad">A run will stop at the first gate that needs a missing tool. Install it and reload this page.</p> : null}
      <p>Runs are kept {status.database === 'postgresql' ? 'in PostgreSQL' : 'as files on the server'}. Records are signed with key {status.key.id}.</p>
      <button type="button" className="plain" onClick={disconnect}>
        Disconnect
      </button>
    </aside>
  );
}

const EMPTY: Request = { repoUrl: '', ref: '', port: '', healthPath: '', previewHours: '72', database: false };
type Field = keyof RunRequestErrors;

function DeployForm() {
  const { api } = useSession();
  const navigate = useNavigate();
  const id = useId();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<RunRequestErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const result = checkRunRequest(form);
    setErrors(result.ok ? {} : result.errors);
    setFailure(null);
    if (!result.ok) {
      document.getElementById(`${id}${Object.keys(result.errors)[0]}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const run = await api!.start(form);
      void navigate(`/runs/${run.id}`);
    } catch (error) {
      if (error instanceof ApiError) setErrors(error.fields);
      setFailure(error instanceof Error ? error.message : 'The run did not start.');
      setBusy(false);
    }
  };
  const input = (name: Field, label: string, hint: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className="field">
      <label htmlFor={`${id}${name}`}>{label}</label>
      <input
        id={`${id}${name}`}
        type="text"
        value={form[name]}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={Boolean(errors[name])}
        aria-describedby={`${id}${name}h`}
        onChange={(e) => {
          setForm({ ...form, [name]: e.target.value });
          if (errors[name]) setErrors({ ...errors, [name]: undefined });
        }}
        {...extra}
      />
      <span id={`${id}${name}h`} className={errors[name] ? 'field-error' : 'hint'}>
        {errors[name] ?? hint}
      </span>
    </div>
  );
  return (
    <form
      className="deploy-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {input('repoUrl', 'Repository', 'A public repository, such as https://github.com/owner/repo', { inputMode: 'url' })}
      {input('ref', 'Branch, tag or commit', 'Leave empty for the default branch')}
      <details>
        <summary>Port, health path and preview</summary>
        <div className="pair">
          {input('port', 'Port', 'Leave empty to read it from the repository', { inputMode: 'numeric' })}
          {input('healthPath', 'Health path', 'Leave empty to look for one')}
          {input('previewHours', 'Keep the preview for', 'Hours, 168 at most', { inputMode: 'numeric' })}
        </div>
        <label className="tick">
          <input type="checkbox" checked={form.database} onChange={(e) => setForm({ ...form, database: e.target.checked })} />
          <span>Start an empty PostgreSQL next to it and pass its address as DATABASE_URL</span>
        </label>
      </details>
      <div className="form-actions">
        <button type="submit" className="beam" disabled={busy}>
          {busy ? 'Starting' : 'Start the run'}
        </button>
      </div>
      {failure ? (
        <p className="field-error" role="alert">
          {failure}
        </p>
      ) : null}
    </form>
  );
}

function Connect() {
  const { link, connect } = useSession();
  const id = useId();
  const [url, setUrl] = useState(link.state === 'failed' ? link.address.url : 'http://127.0.0.1:8206');
  const [token, setToken] = useState('');
  const [bad, setBad] = useState<string | null>(null);
  const busy = link.state === 'connecting';
  const error = bad ?? (link.state === 'failed' ? link.error : null);
  return (
    <section className="connect">
      <h2>Connect your server</h2>
      <pre>
        <code>{`cd backend
npm install
npm start`}</code>
      </pre>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!/^https?:\/\/[^\s/]+/.test(url.trim())) {
            setBad('Write the address with http:// or https:// in front.');
            return;
          }
          setBad(null);
          void connect({ url: url.trim(), token: token.trim() });
        }}
      >
        <div className="field">
          <label htmlFor={`${id}u`}>Server address</label>
          <input id={`${id}u`} type="url" value={url} autoComplete="off" spellCheck={false} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}e` : undefined} onChange={(e) => setUrl(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}t`}>Access token</label>
          <input id={`${id}t`} type="password" value={token} autoComplete="off" aria-describedby={`${id}th`} onChange={(e) => setToken(e.target.value)} />
          <span className="hint" id={`${id}th`}>
            Only if you set AUTODEPLOY_TOKEN. Forgotten when this tab closes.
          </span>
        </div>
        <button type="submit" className="beam" disabled={busy}>
          {busy ? 'Connecting' : 'Connect'}
        </button>
        {error ? (
          <p className="field-error" role="alert" id={`${id}e`}>
            {error}
          </p>
        ) : null}
      </form>
    </section>
  );
}

const ABOUT: Record<string, string> = {
  sampleclean1: 'Passes every gate and gets a signed record.',
  sampleawait1: 'Held by one high finding. You can write the exception.',
  samplesmoke1: 'Held at the smoke test. The app cannot reach its database.',
  samplecrit01: 'Held by a critical finding. The default policy takes no exception.',
};

function SampleStart() {
  return (
    <section className="sample-start">
      <h2>Run the sample</h2>
      <p>Four recorded runs of tidetable, a small Node app made for this page. Your own policy decides how they end.</p>
      <ul>
        {RECORDINGS.map((r) => (
          <li key={r.id}>
            <Link to={`/runs/${r.id}?play`}>{r.subject}</Link>
            <span>{ABOUT[r.id]}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
