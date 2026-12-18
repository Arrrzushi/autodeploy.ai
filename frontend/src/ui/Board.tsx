import type { GateStatus, RunStatus } from '../../../shared/types.ts';

type Kind = GateStatus | RunStatus;

/**
 * Status boards after the signs on European waterways: green with a white bar
 * means passage, red with a white bar means no passage. The shapes differ, so
 * they work without colour, and a word always stands next to them.
 */
export function Board({ status, size = 20 }: { status: Kind; size?: number }) {
  const w = Math.round(size * 1.3);
  return (
    <svg className={`board board-${status}`} width={w} height={size} viewBox="0 0 26 20" aria-hidden="true">
      {status === 'passed' || status === 'released' ? (
        <>
          <rect x="1" y="1" width="24" height="18" fill="var(--go)" />
          <rect x="9.5" y="1" width="7" height="18" fill="var(--enamel)" />
        </>
      ) : status === 'held' ? (
        <>
          <rect x="1" y="1" width="24" height="18" fill="var(--stop)" />
          <rect x="1" y="7" width="24" height="6" fill="var(--enamel)" />
        </>
      ) : status === 'failed' || status === 'stopped' ? (
        <>
          <rect x="1" y="1" width="24" height="18" fill="var(--enamel)" />
          <path d="M1 1 25 19" stroke="var(--stop)" strokeWidth="4" />
          <rect x="2" y="2" width="22" height="16" fill="none" stroke="var(--stop)" strokeWidth="2" />
        </>
      ) : status === 'running' ? (
        <>
          <rect x="1" y="1" width="24" height="18" fill="var(--enamel)" />
          <path className="board-water" d="M1 11q3-2.4 6 0t6 0 6 0 6 0v8H1z" fill="var(--water-mid)" />
        </>
      ) : (
        <rect x="1" y="1" width="24" height="18" fill="var(--enamel)" />
      )}
      <rect x="1" y="1" width="24" height="18" fill="none" stroke="var(--timber)" strokeWidth="1.5" />
    </svg>
  );
}
