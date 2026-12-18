import { GATES, type Run } from '../../../shared/types.ts';
import type { Lamp } from './draw.ts';
import { CHAMBERS } from './geometry.ts';
import type { Goal } from './model.ts';

/** Where the water stops when a gate stays shut. Clearly not level. */
const HELD_FILL = 0.58;

export interface SceneState {
  goal: Goal;
  lamps: Lamp[];
  held: number;
}

/** Turns the state of a run into what the lock should show. */
export function sceneOf(run: Pick<Run, 'gates'>): SceneState {
  const states = GATES.map((id) => run.gates[id]);
  const stuck = states.findIndex((s) => s.status === 'held' || s.status === 'failed');
  const current = states.findIndex((s) => s.status !== 'passed');
  const lamps: Lamp[] = ['green', ...states.map((s): Lamp => (s.status === 'passed' ? 'green' : s.status === 'waiting' ? 'off' : 'red'))];
  if (stuck >= 0) return { goal: { station: stuck, fill: HELD_FILL }, lamps, held: stuck };
  if (current < 0) return { goal: { station: CHAMBERS, fill: 0 }, lamps, held: -1 };
  const state = states[current]!;
  if (state.status === 'waiting') return { goal: { station: current - 1, fill: 1 }, lamps, held: -1 };
  return { goal: { station: current, fill: Math.min(0.96, 0.06 + state.progress * 0.9) }, lamps, held: -1 };
}
