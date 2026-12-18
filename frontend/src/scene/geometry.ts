/*
 * The staircase in world units. x runs upstream, y runs up, z runs away from
 * the viewer (0 is the cut face, 1 the far wall of the chamber).
 *
 * Chamber i lies between gate i and gate i + 1. Its low level is the high level
 * of the chamber below, as in a real staircase lock.
 */

export const CHAMBERS = 6;
export const CHAMBER = 180;
export const RISE = 50;
export const DRAFT_DEPTH = 54;
export const COPING = 18;
export const GATE_OVER = 13;
export const LEAF = 46;

/** How far one step of z moves a point on screen. */
export const DEPTH_X = -38;
export const DEPTH_Y = 20;

/** Distance from a chamber's left gate to the middle of the waiting boat. */
export const BERTH = 80;

export const gateX = (j: number): number => j * CHAMBER;
export const lowLevel = (i: number): number => i * RISE;
export const highLevel = (i: number): number => (i + 1) * RISE;
export const floorOf = (i: number): number => i * RISE - DRAFT_DEPTH;
/** Top of the lockside next to chamber i. -1 is the lower reach. */
export const copingOf = (i: number): number => Math.min(i + 1, CHAMBERS) * RISE + COPING;
export const gateTop = (j: number): number => copingOf(j) + GATE_OVER;

/** Where the boat lies: -1 is the lower reach, 0 to 5 a chamber, 6 the upper reach. */
export const berthX = (k: number): number => k * CHAMBER + BERTH;
