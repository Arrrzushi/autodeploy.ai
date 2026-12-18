import { GATES, type Run } from '../../../shared/types.ts';

const W = 17;
const RISE = 4.6;
const BASE = 46;

/** The staircase as a small mark: full chambers behind the boat, low ones ahead. */
export function Stair({ run }: { run: Pick<Run, 'gates' | 'status'> }) {
  const states = GATES.map((id) => run.gates[id].status);
  const firstShut = states.findIndex((s) => s !== 'passed');
  const at = firstShut < 0 ? GATES.length : firstShut;
  const stuck = run.status === 'held' || run.status === 'failed' || run.status === 'stopped';
  const level = (i: number) => (i < at ? 1 : i === at && states[i] !== 'waiting' ? 0.55 : 0);
  const boatX = at < GATES.length ? at * W + W / 2 : GATES.length * W + 7;
  const boatY = BASE - Math.min(at, 6) * RISE - 6 - (at < 6 ? level(at) * RISE : 0);
  return (
    <svg className="stair" width="128" height="52" viewBox="0 0 128 52" aria-hidden="true">
      {GATES.map((id, i) => {
        const floor = BASE - i * RISE;
        const top = floor - 6 - level(i) * RISE;
        return (
          <g key={id}>
            <rect x={i * W} y={top} width={W} height={floor - top} fill={level(i) > 0 ? 'var(--water-mid)' : '#8fb3a6'} />
            <path d={`M${i * W} ${floor}h${W}v${-RISE}`} fill="none" stroke="var(--timber)" strokeWidth="1.4" />
            <path
              d={`M${(i + 1) * W} ${floor - RISE}v${-13}`}
              stroke={stuck && i === at ? 'var(--stop)' : 'var(--timber)'}
              strokeWidth={stuck && i === at ? 3.4 : 1.6}
            />
          </g>
        );
      })}
      <rect x={6 * W} y={BASE - 6 * RISE - 6} width={26} height={6} fill="#8fb3a6" />
      <path d={`M${6 * W} ${BASE - 6 * RISE}h26`} stroke="var(--timber)" strokeWidth="1.4" />
      <g transform={`translate(${boatX} ${boatY})`}>
        <path d="M-6-3H5l3-1-1.6 5.4H-6z" fill="var(--yellow)" stroke="var(--timber)" strokeWidth="1.1" strokeLinejoin="round" />
        <path d="M-4.6-3v-4h4v4z" fill="var(--enamel)" stroke="var(--timber)" strokeWidth="1" />
      </g>
    </svg>
  );
}
