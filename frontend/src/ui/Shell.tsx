import { useEffect, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { useSession } from '../data/session.tsx';

export function Mark() {
  return (
    <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="3" fill="var(--timber)" />
      <path d="M4 22q3-2.2 6 0t6 0 6 0 6 0v6H4z" fill="#4f9c86" />
      <path d="M8 15h13l5-2-2.4 7.4H8z" fill="var(--yellow)" />
      <path d="M10 15V9h6v6z" fill="var(--enamel)" />
    </svg>
  );
}

function Mode() {
  const { link } = useSession();
  if (link.state === 'connected') {
    return (
      <Link className="mode" to="/new">
        <span className="mode-lamp on" aria-hidden="true" /> Connected
        <span className="more"> to {new URL(link.address.url, location.href).host}</span>
      </Link>
    );
  }
  if (link.state === 'connecting') return <span className="mode">Connecting</span>;
  return (
    <Link className="mode" to="/new">
      <span className="mode-lamp" aria-hidden="true" /> {link.state === 'failed' ? 'Server not reached' : 'Sample mode'}
      <span className="more">{link.state === 'failed' ? ', showing the sample' : ', no server'}</span>
    </Link>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <>
      <a className="skip" href="#main" onClick={(e) => {
        e.preventDefault();
        document.getElementById('main')?.focus();
      }}>
        Skip to content
      </a>
      <header className="bar">
        <Link to="/" className="brand">
          <Mark /> Autodeploy
        </Link>
        <nav aria-label="Main">
          <NavLink to="/runs">Runs</NavLink>
          <NavLink to="/policy">Policy</NavLink>
          <NavLink to="/new">New deploy</NavLink>
        </nav>
        <Mode />
      </header>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
    </>
  );
}

export function Page({ title, lead, aside, children }: { title: string; lead?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  useTitle(title);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          {lead ? <p className="lead">{lead}</p> : null}
        </div>
        {aside}
      </div>
      {children}
    </div>
  );
}

export function useTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} - Autodeploy`;
  }, [title]);
}

/** Told once per page, where sample data is on screen. */
export function SampleNote({ many = false }: { many?: boolean }) {
  return (
    <p className="sample-note">
      <strong>{many ? 'Sample runs.' : 'Sample run.'}</strong> The components and findings are real and public, looked up on 18 December 2026. The app, logs, timings and digests are made up,
      because no container was built.
    </p>
  );
}

export function Problem({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="problem" role="alert">
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  );
}

export function Waiting({ what }: { what: string }) {
  return (
    <p className="waiting" role="status">
      <svg width="64" height="20" viewBox="0 0 64 20" aria-hidden="true">
        <path d="M-32 12q4-4 8 0t8 0 8 0 8 0 8 0 8 0 8 0 8 0 8 0 8 0 8 0 8 0" fill="none" stroke="currentColor" strokeWidth="2.5" />
      </svg>
      Loading {what}
    </p>
  );
}
