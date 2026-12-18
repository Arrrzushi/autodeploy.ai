import { useCallback, useEffect, useState } from 'react';
import { GATES } from '../../../shared/types.ts';
import { TRANSIT_SECONDS } from '../scene/model.ts';
import { END, type Moment } from './derive.ts';

/** Replay length of each gate in seconds. The recorded times are longer. */
const PACE = [2.4, 4.2, 2.8, 3, 3.4, 2.4];
const TICK = 0.1;

export interface Replay {
  moment: Moment;
  playing: boolean;
  /** Changes when the picture should jump instead of sail. */
  jump: number;
  start: () => void;
  finish: () => void;
}

/**
 * Plays a recording against the clock. `stopsAt` is the gate that will not open,
 * or the number of gates when all of them do.
 */
export function useReplay(stopsAt: number, autoplay: Moment | null): Replay {
  const [state, setState] = useState(() => ({
    moment: autoplay ?? END,
    // Seconds until work at the current gate begins, while the boat sails in.
    sail: autoplay && autoplay.share === 0 ? 1.2 : 0,
    playing: autoplay !== null,
    jump: 0,
  }));
  const { playing } = state;

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      setState((s) => {
        if (s.sail > 0) return { ...s, sail: s.sail - TICK };
        const { gate } = s.moment;
        const share = s.moment.share + TICK / PACE[gate]!;
        if (share < 1) return { ...s, moment: { gate, share } };
        if (gate >= stopsAt || gate === GATES.length - 1) return { ...s, moment: END, playing: false };
        return { ...s, moment: { gate: gate + 1, share: 0 }, sail: TRANSIT_SECONDS };
      });
    }, TICK * 1000);
    return () => clearInterval(timer);
  }, [playing, stopsAt]);

  const start = useCallback(() => setState((s) => ({ moment: { gate: 0, share: 0 }, sail: 1.2, playing: true, jump: s.jump + 1 })), []);
  const finish = useCallback(() => setState((s) => ({ ...s, moment: END, sail: 0, playing: false })), []);
  return { moment: state.moment, playing, jump: state.jump, start, finish };
}
