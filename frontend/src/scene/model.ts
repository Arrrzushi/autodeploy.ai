import { CHAMBER, CHAMBERS, berthX, highLevel, lowLevel } from './geometry.ts';

/*
 * The moving parts of the lock, without any drawing. The scene is given a goal
 * (which chamber, and how full) and works its way there by the rules of a real
 * lock: a gate only moves when the water on both sides is level, and the boat
 * only moves when the gate ahead is open. The goal can change at any moment and
 * in either direction.
 */

export interface Goal {
  /** -1 lower reach, 0 to 5 chamber, 6 upper reach. */
  station: number;
  /** How full the chamber at the station should be, 0 to 1. */
  fill: number;
}

const COLUMNS = 36;
const STEP = 1 / 120;

/** A strip of water whose surface carries waves. */
export class Surface {
  readonly height = new Float32Array(COLUMNS);
  private readonly speed = new Float32Array(COLUMNS);

  push(at: number, force: number): void {
    const i = Math.max(0, Math.min(COLUMNS - 1, Math.round(at * (COLUMNS - 1))));
    this.speed[i]! += force;
    if (i > 0) this.speed[i - 1]! += force * 0.5;
    if (i < COLUMNS - 1) this.speed[i + 1]! += force * 0.5;
  }

  step(dt: number): void {
    const { height: h, speed: v } = this;
    let mean = 0;
    for (let i = 0; i < COLUMNS; i++) {
      const left = h[i > 0 ? i - 1 : i]!;
      const right = h[i < COLUMNS - 1 ? i + 1 : i]!;
      v[i]! += (900 * (left + right - 2 * h[i]!) - 5 * h[i]!) * dt;
      v[i]! *= 1 - 1.5 * dt;
    }
    for (let i = 0; i < COLUMNS; i++) {
      h[i] = Math.max(-7, Math.min(7, h[i]! + v[i]! * dt));
      mean += h[i]!;
    }
    mean /= COLUMNS;
    for (let i = 0; i < COLUMNS; i++) h[i]! -= mean;
  }

  at(share: number): number {
    const p = Math.max(0, Math.min(0.9999, share)) * (COLUMNS - 1);
    const i = Math.floor(p);
    return this.height[i]! + (this.height[i + 1]! - this.height[i]!) * (p - i);
  }
}

export interface Bubble {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  chamber: number;
}

export class LockModel {
  goal: Goal = { station: -1, fill: 0 };
  /** Chamber the boat is in, or heading to. */
  station = -1;
  boatX = berthX(-1);
  boatV = 0;
  boatY = 0;
  boatTilt = 0;
  private boatYV = 0;
  readonly fill = new Float32Array(CHAMBERS);
  /** Signed filling speed of each chamber, in fills per second. */
  readonly flow = new Float32Array(CHAMBERS);
  /** 0 shut, 1 open. */
  readonly gate = new Float32Array(CHAMBERS + 1);
  /** One surface per chamber, then the lower and the upper reach. */
  readonly surfaces = Array.from({ length: CHAMBERS + 2 }, () => new Surface());
  bubbles: Bubble[] = [];
  time = 0;
  /** Share of the crate that is on deck. It is loaded when the build has passed. */
  crate = 0;
  /** Gate the boat is passing, so it stays open until the boat is clear. */
  private crossing = -1;
  private rest = 0;
  private seed = 7;

  private random(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  levelAt(station: number): number {
    if (station < 0) return 0;
    if (station >= CHAMBERS) return highLevel(CHAMBERS - 1);
    return lowLevel(station) + this.fill[station]! * (highLevel(station) - lowLevel(station));
  }

  /** The stretch of water a point lies in: -1, 0 to 5, or 6. */
  static stretch(x: number): number {
    return Math.max(-1, Math.min(CHAMBERS, Math.floor(x / CHAMBER)));
  }

  surfaceOf(station: number): Surface {
    const i = station < 0 ? CHAMBERS : station >= CHAMBERS ? CHAMBERS + 1 : station;
    return this.surfaces[i]!;
  }

  /** Water height at x, with waves. */
  heightAt(x: number): number {
    const s = LockModel.stretch(x);
    const share = s < 0 ? 1 + x / (2 * CHAMBER) : s >= CHAMBERS ? (x - CHAMBERS * CHAMBER) / (2 * CHAMBER) : x / CHAMBER - s;
    return this.levelAt(s) + this.surfaceOf(s).at(share) + this.swell(x);
  }

  swell(x: number): number {
    const t = this.time;
    return 0.7 * Math.sin(x * 0.045 + t * 1.1) + 0.4 * Math.sin(x * 0.11 - t * 1.7) + 0.25 * Math.sin(x * 0.021 + t * 0.6);
  }

  /** Goes straight to the goal, without the journey. Used on load and for reduced motion. */
  settle(): void {
    const { station, fill } = this.goal;
    this.station = station;
    this.boatX = berthX(station);
    this.boatV = 0;
    for (let i = 0; i < CHAMBERS; i++) {
      this.fill[i] = i < station ? 1 : i === station ? fill : 0;
      this.flow[i] = 0;
    }
    this.gate.fill(0);
    this.crossing = -1;
    this.crate = station >= 2 ? 1 : 0;
    this.boatY = this.heightAt(this.boatX);
    this.boatYV = 0;
    this.bubbles = [];
  }

  get arrived(): boolean {
    return Math.abs(this.boatX - berthX(this.station)) < 6 && Math.abs(this.boatV) < 14;
  }

  /** True when nothing is left to do for the current goal. */
  get atGoal(): boolean {
    return (
      this.station === this.goal.station &&
      this.arrived &&
      (this.station < 0 || this.station >= CHAMBERS || Math.abs(this.fill[this.station]! - this.goal.fill) < 0.01)
    );
  }

  advance(seconds: number): void {
    this.rest = Math.min(this.rest + seconds, 0.1);
    while (this.rest >= STEP) {
      this.rest -= STEP;
      this.step(STEP);
    }
  }

  private moveWater(i: number, target: number, dt: number, hurry: number): void {
    const now = this.fill[i]!;
    const gap = target - now;
    // Flow through an opening grows with the root of the height difference, so it
    // rushes at first and creeps at the end. The floor value lets it finish.
    const wanted = Math.abs(gap) < 0.001 ? 0 : Math.sign(gap) * (0.06 + 0.78 * Math.sqrt(Math.abs(gap))) * hurry;
    const eased = this.flow[i]! + (wanted - this.flow[i]!) * Math.min(1, dt * 5);
    const delta = eased * dt;
    const overshoots = Math.abs(delta) >= Math.abs(gap) && Math.sign(delta) === Math.sign(gap);
    this.fill[i] = overshoots || gap === 0 ? target : now + delta;
    this.flow[i] = overshoots || gap === 0 ? 0 : eased;
  }

  private step(dt: number): void {
    this.time += dt;
    const { goal } = this;
    const arrived = this.arrived;
    const up = goal.station > this.station;
    const down = goal.station < this.station;
    let openGate = -1;

    if (!arrived) {
      // Under way. The gate we are passing through stays open behind us.
      openGate = this.crossing;
    } else if (up) {
      const here = this.station;
      const level = here < 0 || this.fill[here]! > 0.995;
      const nextLow = here + 1 >= CHAMBERS || this.fill[here + 1]! < 0.005;
      if (level && nextLow && this.gatesShutExcept(here + 1)) openGate = here + 1;
    } else if (down) {
      const here = this.station;
      const level = here >= CHAMBERS || this.fill[here]! < 0.005;
      const nextHigh = here - 1 < 0 || this.fill[here - 1]! > 0.995;
      if (level && nextHigh && this.gatesShutExcept(here)) openGate = here;
    }

    for (let j = 0; j <= CHAMBERS; j++) {
      const target = j === openGate ? 1 : 0;
      const g = this.gate[j]!;
      this.gate[j] = target > g ? Math.min(1, g + dt / 0.75) : Math.max(0, g - dt / 0.85);
    }

    if (arrived && openGate >= 0 && this.gate[openGate]! >= 0.98) {
      this.station += up ? 1 : -1;
      this.crossing = openGate;
    }

    // Open the sluices wider when the boat has more than this chamber to go.
    const hurry = 1 + 0.8 * Math.min(2, Math.abs(goal.station - this.station));
    for (let i = 0; i < CHAMBERS; i++) {
      if (this.gate[i]! > 0.02 || this.gate[i + 1]! > 0.02) {
        this.flow[i] = 0;
        continue;
      }
      let target: number;
      if (i === this.station && arrived) target = up ? 1 : down ? 0 : goal.fill;
      else if (i < this.station) target = 1;
      else if (i > this.station) target = 0;
      else continue;
      this.moveWater(i, target, dt, hurry);
    }

    this.moveBoat(dt);
    this.disturb(dt);
    for (const s of this.surfaces) s.step(dt);
    this.moveBubbles(dt);

    const loaded = this.station >= 2 ? 1 : 0;
    this.crate += (loaded - this.crate) * Math.min(1, dt * 4);
  }

  private gatesShutExcept(j: number): boolean {
    return this.gate.every((g, i) => i === j || g < 0.02);
  }

  private moveBoat(dt: number): void {
    const target = berthX(this.station);
    const gap = target - this.boatX;
    // A heavy boat: slow to get going, slow to stop. Damping is just past critical.
    const pull = Math.max(-760, Math.min(760, gap * 14)) - this.boatV * 6.4;
    this.boatV += pull * dt;
    this.boatX += this.boatV * dt;
    if (Math.abs(gap) < 0.2 && Math.abs(this.boatV) < 0.5) {
      this.boatX = target;
      this.boatV = 0;
    }
    const bow = this.heightAt(this.boatX + 38);
    const stern = this.heightAt(this.boatX - 38);
    const water = (bow + stern + this.heightAt(this.boatX)) / 3;
    this.boatYV += ((water - this.boatY) * 60 - this.boatYV * 7) * dt;
    this.boatY += this.boatYV * dt;
    const tilt = Math.atan2(bow - stern, 76) * 0.8 + Math.max(-0.02, Math.min(0.02, this.boatV * 0.00012));
    this.boatTilt += (tilt - this.boatTilt) * Math.min(1, dt * 6);
  }

  private disturb(dt: number): void {
    for (let i = 0; i < CHAMBERS; i++) {
      const strength = Math.abs(this.flow[i]!);
      if (strength < 0.02) continue;
      const surface = this.surfaces[i]!;
      // Filling boils up by the upper gate, emptying pulls down by the lower one.
      const at = this.flow[i]! > 0 ? 0.78 + this.random() * 0.2 : this.random() * 0.15;
      surface.push(at, (this.random() - 0.42) * strength * 42);
      if (this.flow[i]! > 0 && this.random() < strength * dt * 330 && this.bubbles.length < 320) {
        const floor = lowLevel(i) - 40;
        this.bubbles.push({
          x: (i + 1) * CHAMBER - 4 - this.random() * 8,
          y: floor + this.random() * 14,
          z: 0.12 + this.random() * 0.76,
          vx: -(30 + this.random() * 170) * (0.5 + strength),
          vy: -4 + this.random() * 30,
          age: 0,
          life: 0.8 + this.random() * 1.3,
          size: 0.7 + this.random() ** 2 * 3.1,
          chamber: i,
        });
      }
    }
    const speed = Math.abs(this.boatV);
    if (speed > 8) {
      const bow = this.boatX + Math.sign(this.boatV) * 46;
      const s = LockModel.stretch(bow);
      const share = s < 0 ? 1 + bow / (2 * CHAMBER) : s >= CHAMBERS ? (bow - CHAMBERS * CHAMBER) / (2 * CHAMBER) : bow / CHAMBER - s;
      this.surfaceOf(s).push(share, speed * dt * 4.5);
    }
  }

  private moveBubbles(dt: number): void {
    for (const b of this.bubbles) {
      b.age += dt;
      b.vx *= 1 - 1.9 * dt;
      b.vy += 34 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      const top = this.levelAt(b.chamber);
      if (b.y > top) {
        // At the surface a bubble turns into foam and drifts.
        b.y = top;
        b.vy = 0;
        b.vx *= 1 - 2 * dt;
      }
    }
    this.bubbles = this.bubbles.filter((b) => b.age < b.life);
  }
}

/** Seconds from a full chamber to the berth in the next one. Used to pace the sample run. */
export const TRANSIT_SECONDS = 2.6;
