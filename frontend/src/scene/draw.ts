import {
  CHAMBER,
  CHAMBERS,
  DEPTH_X,
  DEPTH_Y,
  LEAF,
  RISE,
  copingOf,
  floorOf,
  gateTop,
  gateX,
  highLevel,
  lowLevel,
} from './geometry.ts';
import type { LockModel } from './model.ts';

export interface View {
  /** Pixels per world unit. */
  scale: number;
  /** Screen position of the world origin. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Lamp = 'off' | 'red' | 'green';

type Ctx = CanvasRenderingContext2D;
type Point = readonly [number, number];

const INK = '#14201D';
const C = {
  wall: '#B4BFBA',
  joint: '#9BA8A2',
  wet: '#6F8479',
  slime: '#4D6F60',
  coping: '#F4F7F5',
  copingTop: '#DCE3DF',
  riser: '#8C9993',
  land: '#A9BBA9',
  landFar: '#BBCABB',
  concrete: '#C6CFCB',
  speck: '#94A19B',
  earth: '#17332C',
  stratum: '#21443B',
  timber: '#1B2824',
  timberLit: '#31433D',
  yellow: '#FFC61A',
  yellowDark: '#DFA400',
  yellowLight: '#FFDA66',
  white: '#FAFCFB',
  glass: '#2C5C57',
  red: '#C2281D',
  green: '#2FA36B',
};

/** Projects a world point to the flat drawing plane, y pointing down. */
const at = (x: number, y: number, z = 0): Point => [x + DEPTH_X * z, -(y + DEPTH_Y * z)];

function poly(g: Ctx, points: readonly Point[], fill?: string | CanvasGradient, stroke?: string, width = 1): void {
  g.beginPath();
  points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath();
  if (fill) {
    g.fillStyle = fill;
    g.fill();
  }
  if (stroke) {
    g.strokeStyle = stroke;
    g.lineWidth = width;
    g.stroke();
  }
}

function strokeLine(g: Ctx, a: Point, b: Point, colour: string, width: number): void {
  g.strokeStyle = colour;
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(a[0], a[1]);
  g.lineTo(b[0], b[1]);
  g.stroke();
}

/** Repeatable noise for stone and gravel. */
const noise = (n: number): number => {
  const v = Math.sin(n * 127.1) * 43758.5453;
  return v - Math.floor(v);
};

/** Stone, earth and everything else that never moves. Drawn once into its own canvas. */
export function drawStructure(g: Ctx, left: number, right: number, bottom: number): void {
  g.lineJoin = 'round';
  const lands = Array.from({ length: CHAMBERS + 2 }, (_, n) => n - 1);

  // Lockside, from the top down, so each terrace stands in front of the next.
  for (const i of lands.toReversed()) {
    const x0 = i < 0 ? left : gateX(i);
    const x1 = i >= CHAMBERS ? right : gateX(i + 1);
    const top = copingOf(i);
    poly(g, [at(x0, top, 1.3), at(x1, top, 1.3), at(x1, top, 2.7), at(x0, top, 2.7)], C.land);
    poly(g, [at(x0, top, 2.35), at(x1, top, 2.35), at(x1, top, 2.7), at(x0, top, 2.7)], C.landFar);
    if (i >= 0) {
      // The face of the step down to the terrace below.
      const low = copingOf(i - 1);
      if (top > low) {
        poly(g, [at(x0, low, 1), at(x0, top, 1), at(x0, top, 2.7), at(x0, low, 2.7)], C.riser);
        for (let z = 1.35; z < 2.6; z += 0.42) strokeLine(g, at(x0, low, z), at(x0, top, z), '#7E8C85', 0.8);
        strokeLine(g, at(x0, (low + top) / 2, 1), at(x0, (low + top) / 2, 2.7), '#7E8C85', 0.8);
      }
    }
    drawWall(g, i, x0, x1, top);
    poly(g, [at(x0, top, 1), at(x1, top, 1), at(x1, top, 1.3), at(x0, top, 1.3)], C.copingTop);
    poly(g, [at(x0, top, 1), at(x1, top, 1), at(x1, top - 4.5, 1), at(x0, top - 4.5, 1)], C.coping);
  }

  for (let i = 0; i < CHAMBERS; i++) drawBollard(g, gateX(i) + 62, copingOf(i));
  drawHut(g, gateX(CHAMBERS) + 74, copingOf(CHAMBERS));

  // Chamber floors, seen through the water.
  for (const i of lands) {
    const x0 = i < 0 ? left : gateX(i);
    const x1 = i >= CHAMBERS ? right : gateX(i + 1);
    const y = i < 0 ? floorOf(0) : floorOf(Math.min(i, CHAMBERS));
    poly(g, [at(x0, y), at(x1, y), at(x1, y, 1), at(x0, y, 1)], '#71837A');
    if (i >= 1) {
      // The sill under the gate.
      poly(g, [at(x0, floorOf(i - 1)), at(x0, y), at(x0, y, 1), at(x0, floorOf(i - 1), 1)], '#5F7168');
    }
  }

  // The cut: concrete, then earth.
  const THICK = 15;
  const step: Point[] = [at(left, floorOf(0))];
  const under: Point[] = [at(left, floorOf(0) - THICK)];
  for (let j = 1; j <= CHAMBERS; j++) {
    step.push(at(gateX(j), floorOf(j - 1)), at(gateX(j), floorOf(j)));
    under.push(at(gateX(j) + THICK, floorOf(j - 1) - THICK), at(gateX(j) + THICK, floorOf(j) - THICK));
  }
  step.push(at(right, floorOf(CHAMBERS)));
  under.push(at(right, floorOf(CHAMBERS) - THICK));
  poly(g, [...under, at(right, bottom), at(left, bottom)], C.earth);
  g.save();
  g.beginPath();
  [...under, at(right, bottom), at(left, bottom)].forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.clip();
  // Layers of soil that follow the slope of the stairs.
  g.lineCap = 'round';
  for (let n = 0; n < 420; n++) {
    const x = left + noise(n) * (right - left);
    const depth = 14 + noise(n + 900) ** 1.6 * 520;
    const y = floorOf(0) + Math.max(0, Math.min(CHAMBERS, x / CHAMBER)) * RISE - depth;
    const len = 6 + noise(n + 400) * 34;
    const slope = x > 0 && x < CHAMBERS * CHAMBER ? (RISE / CHAMBER) * len : 0;
    strokeLine(g, at(x, y), at(x + len, y + slope), C.stratum, 1 + noise(n + 77) * 1.6);
  }
  g.restore();
  poly(g, [...step, ...under.toReversed()], C.concrete, INK, 1.1);
  for (let n = 0; n < 360; n++) {
    const x = left + noise(n + 5) * (right - left);
    const i = Math.max(0, Math.min(CHAMBERS, Math.floor(x / CHAMBER)));
    if (i > 0 && x - gateX(i) < THICK) continue;
    const y = floorOf(i) - 2.5 - noise(n + 31) * (THICK - 5);
    const [px, py] = at(x, y);
    g.fillStyle = C.speck;
    g.beginPath();
    g.ellipse(px, py, 0.7 + noise(n + 9) * 1.5, 0.6 + noise(n + 12), noise(n) * 3, 0, 7);
    g.fill();
  }
}

function drawBollard(g: Ctx, x: number, y: number): void {
  const z = 1.5;
  poly(g, [at(x - 2.6, y, z), at(x + 2.6, y, z), at(x + 2, y + 8, z), at(x - 2, y + 8, z)], INK);
  poly(g, [at(x - 4, y + 8, z), at(x + 4, y + 8, z), at(x + 4, y + 11, z), at(x - 4, y + 11, z)], C.white, INK, 0.8);
}

/** The lock keeper's hut, at the top where a finished deploy comes out. */
function drawHut(g: Ctx, x: number, y: number): void {
  const z0 = 1.62;
  const z1 = 2.4;
  const w = 58;
  const h = 34;
  poly(g, [at(x, y, z0), at(x, y + h, z0), at(x, y + h + 17, (z0 + z1) / 2), at(x, y + h, z1), at(x, y, z1)], '#C9D3CF', INK, 1);
  poly(g, [at(x, y, z0), at(x + w, y, z0), at(x + w, y + h, z0), at(x, y + h, z0)], C.white, INK, 1);
  poly(g, [at(x - 4, y + h - 3, z0 - 0.06), at(x + w + 4, y + h - 3, z0 - 0.06), at(x + w + 4, y + h + 18, (z0 + z1) / 2), at(x - 4, y + h + 18, (z0 + z1) / 2)], '#2B3D37', INK, 1);
  poly(g, [at(x + 7, y, z0), at(x + 19, y, z0), at(x + 19, y + 24, z0), at(x + 7, y + 24, z0)], '#17614F', INK, 1);
  poly(g, [at(x + 28, y + 11, z0), at(x + 50, y + 11, z0), at(x + 50, y + 25, z0), at(x + 28, y + 25, z0)], C.glass, INK, 1);
  strokeLine(g, at(x + 39, y + 11, z0), at(x + 39, y + 25, z0), C.white, 1.4);
  strokeLine(g, at(x + 28, y + 18, z0), at(x + 50, y + 18, z0), C.white, 1.4);
  poly(g, [at(x, y, z0), at(x + w, y, z0), at(x + w, y + 4, z0), at(x, y + 4, z0)], INK);
  poly(g, [at(x + 42, y + h + 10, 2), at(x + 49, y + h + 10, 2), at(x + 49, y + h + 27, 2), at(x + 42, y + h + 27, 2)], '#8C9993', INK, 1);
}

function drawWall(g: Ctx, i: number, x0: number, x1: number, top: number): void {
  const floor = i < 0 ? floorOf(0) : floorOf(Math.min(i, CHAMBERS));
  const high = i < 0 ? 0 : i >= CHAMBERS ? highLevel(CHAMBERS - 1) : highLevel(i);
  const low = i < 0 ? 0 : i >= CHAMBERS ? high : lowLevel(i);
  const face = g.createLinearGradient(0, at(0, high + 5, 1)[1], 0, at(0, low - 4, 1)[1]);
  face.addColorStop(0, C.wall);
  face.addColorStop(0.12, C.wet);
  face.addColorStop(1, C.slime);
  poly(g, [at(x0, floor, 1), at(x1, floor, 1), at(x1, top, 1), at(x0, top, 1)], C.wall);
  poly(g, [at(x0, floor, 1), at(x1, floor, 1), at(x1, high + 5, 1), at(x0, high + 5, 1)], face);
  // Courses of stone.
  const COURSE = 11;
  g.save();
  g.globalAlpha = 0.5;
  let row = 0;
  for (let y = top - 4.5; y > floor; y -= COURSE) {
    strokeLine(g, at(x0, y, 1), at(x1, y, 1), y > high + 5 ? C.joint : '#3F5C50', 0.7);
    for (let x = x0 + (row % 2 ? 12 : 26); x < x1; x += 28) {
      strokeLine(g, at(x, y, 1), at(x, Math.max(floor, y - COURSE), 1), y > high + 5 ? C.joint : '#3F5C50', 0.7);
    }
    row += 1;
  }
  g.restore();
  if (i >= 0 && i < CHAMBERS) drawGauge(g, x0 + 66, low - 14, high + 12);
}

/** The painted depth board. It shows at a glance how full a chamber is. */
function drawGauge(g: Ctx, x: number, from: number, to: number): void {
  poly(g, [at(x - 4.5, from, 1), at(x + 4.5, from, 1), at(x + 4.5, to, 1), at(x - 4.5, to, 1)], C.white, INK, 0.8);
  for (let y = from + 1, n = 0; y < to - 4; y += 5, n++) {
    if (n % 2) continue;
    const half = n % 4 === 0 ? 4.5 : 0;
    poly(g, [at(x - 4.5, y, 1), at(x + half, y, 1), at(x + half, y + 5, 1), at(x - 4.5, y + 5, 1)], INK);
  }
}

/** One stretch of water: far wall side first, then the cut face in front. */
function drawWater(g: Ctx, m: LockModel, station: number, x0: number, x1: number, part: 'top' | 'face'): void {
  const level = m.levelAt(station);
  const floor = station < 0 ? floorOf(0) : floorOf(Math.min(station, CHAMBERS));
  const wave = m.surfaceOf(station);
  const share = (x: number) =>
    station < 0 ? 1 + x / (2 * CHAMBER) : station >= CHAMBERS ? (x - CHAMBERS * CHAMBER) / (2 * CHAMBER) : x / CHAMBER - station;
  const STEP = 6;
  const line = (z: number, scale: number, shift: number): Point[] => {
    const points: Point[] = [];
    for (let x = x0; x < x1 + STEP; x += STEP) {
      const cx = Math.min(x, x1);
      points.push(at(cx, level + (wave.at(share(cx)) + m.swell(cx + shift)) * scale, z));
    }
    return points;
  };
  const front = line(0, 1, 0);

  if (part === 'top') {
    const back = line(1, 0.5, 70);
    const yBack = at(0, level, 1)[1];
    const yFront = at(0, level, 0)[1];
    const sheen = g.createLinearGradient(0, yBack, 0, yFront);
    sheen.addColorStop(0, '#8DC0AD');
    sheen.addColorStop(0.45, '#5EA08B');
    sheen.addColorStop(1, '#3B8270');
    poly(g, [...front, ...back.toReversed()], sheen);
    // Glints: short strokes that slide along the swell.
    g.lineCap = 'round';
    const from = Math.ceil(x0 / 26);
    for (let n = from; n * 26 < x1; n++) {
      for (const z of [0.28, 0.55, 0.82]) {
        const drift = ((m.time * (5 + z * 4) + noise(n * 3 + z * 10) * 60) % 60) - 30;
        const x = n * 26 + drift;
        const length = 8 + noise(n + z) * 16;
        if (x < x0 + 2 || x + length > x1 - 2) continue;
        const y = level + (wave.at(share(x)) + m.swell(x)) * 0.7;
        const a = 0.5 + 0.5 * Math.sin(m.time * 1.3 + n * 2.1 + z * 9);
        g.globalAlpha = 0.16 + 0.5 * a;
        strokeLine(g, at(x, y, z), at(x + length, y, z), '#D6EEE5', 1.1);
      }
    }
    g.globalAlpha = 1;
    return;
  }

  const [, yTop] = at(0, level);
  const [, yFloor] = at(0, floor);
  const body = g.createLinearGradient(0, yTop, 0, yFloor);
  body.addColorStop(0, 'rgba(42,118,100,.90)');
  body.addColorStop(0.35, 'rgba(22,88,74,.92)');
  body.addColorStop(1, 'rgba(10,56,47,.95)');
  poly(g, [...front, at(x1, floor), at(x0, floor)], body);
  // Two slower layers under the surface give the water some depth.
  for (const [drop, shift, alpha, size] of [[7, 130, 0.2, 1.7], [17, 310, 0.13, 2.6]] as const) {
    if (level - floor < drop + 6) continue;
    const points: Point[] = [];
    for (let x = x0; x < x1 + STEP; x += STEP) {
      const cx = Math.min(x, x1);
      points.push(at(cx, level - drop + m.swell(cx * 0.8 + shift) * size + wave.at(share(cx)) * 0.5));
    }
    g.globalAlpha = alpha;
    poly(g, [...points, ...front.toReversed()], '#9AD6C0');
  }
  g.globalAlpha = 0.95;
  g.strokeStyle = '#DDF2EA';
  g.lineWidth = 1.5;
  g.beginPath();
  front.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.stroke();
  g.globalAlpha = 1;
}

/** A swinging gate has water on both sides, so its lower part is seen through it. */
function drawGate(g: Ctx, j: number, open: number, level: number, lamp: Lamp, held: boolean): void {
  if (open > 0.02) {
    const angle = ((open * open * (3 - 2 * open)) * Math.PI) / 2;
    const [ax, ay] = at(gateX(j), level, 1);
    const [bx, by] = at(gateX(j) + LEAF * Math.sin(angle), level, 1 - Math.cos(angle));
    const FAR = 600;
    g.save();
    g.globalAlpha = 0.2;
    g.beginPath();
    [[ax, ay], [bx, by], [bx + 4, by], [bx + 4, by + FAR], [ax - 4, ay + FAR], [ax - 4, ay]].forEach(([x, y], i) => (i ? g.lineTo(x!, y!) : g.moveTo(x!, y!)));
    g.clip();
    paintGate(g, j, open, lamp, held);
    g.restore();
    g.save();
    g.beginPath();
    [[ax - FAR, ay], [ax, ay], [bx, by], [bx + FAR, by], [bx + FAR, by - FAR], [ax - FAR, ay - FAR]].forEach(([x, y], i) => (i ? g.lineTo(x!, y!) : g.moveTo(x!, y!)));
    g.clip();
    paintGate(g, j, open, lamp, held);
    g.restore();
    return;
  }
  paintGate(g, j, open, lamp, held);
}

function paintGate(g: Ctx, j: number, open: number, lamp: Lamp, held: boolean): void {
  const eased = open * open * (3 - 2 * open);
  const angle = (eased * Math.PI) / 2;
  const hinge = gateX(j);
  const sill = floorOf(j);
  const top = gateTop(j);
  const u = (s: number) => [hinge + LEAF * Math.sin(angle) * s, 1 - Math.cos(angle) * s] as const;
  const p = (s: number, y: number): Point => {
    const [x, z] = u(s);
    return at(x, y, z);
  };
  // Leaf.
  poly(g, [p(0, sill), p(1, sill), p(1, top - 5), p(0, top - 5)], C.timber);
  for (let s = 0.2; s < 1; s += 0.2) strokeLine(g, p(s, sill), p(s, top - 5), '#0E1714', 0.8);
  for (const share of [0.1, 0.36, 0.62, 0.86]) {
    const y = sill + (top - 5 - sill) * share;
    poly(g, [p(0, y), p(1, y), p(1, y + 4), p(0, y + 4)], C.timberLit);
  }
  // White walkway and post at the free end.
  poly(g, [p(0, top - 9), p(1, top - 9), p(1, top - 5), p(0, top - 5)], C.white);
  const [fx, fz] = u(1);
  poly(g, [at(fx - 2.6, sill, fz), at(fx + 2.6, sill, fz), at(fx + 2.6, top - 1, fz), at(fx - 2.6, top - 1, fz)], C.timber);
  poly(g, [at(fx - 2.6, top - 6, fz), at(fx + 2.6, top - 6, fz), at(fx + 2.6, top - 1, fz), at(fx - 2.6, top - 1, fz)], C.white);

  // Balance beam: black, with the white end people push against.
  const BEAM = 1.75;
  const b = (s: number, y: number): Point => {
    // Runs on past the hinge, away from the leaf.
    const x = hinge - 62 * Math.sin(angle) * s;
    const z = 1 + BEAM * Math.cos(angle) * s;
    return at(x, y, z);
  };
  poly(g, [p(1, top - 3), b(0.62, top - 3), b(0.62, top + 5), p(1, top + 5)], C.timber);
  poly(g, [b(0.62, top - 3), b(1, top - 3), b(1, top + 5), b(0.62, top + 5)], C.white, INK, 0.8);

  // Signal light on the lockside.
  const lx = hinge + 20;
  const base = copingOf(j);
  strokeLine(g, at(lx, base, 1.5), at(lx, base + 20, 1.5), INK, 2);
  const [bx, by] = at(lx, base + 34, 1.5);
  g.fillStyle = INK;
  g.beginPath();
  g.roundRect(bx - 5, by - 3, 10, 18, 2);
  g.fill();
  for (const [n, name] of [['red', C.red], ['green', C.green]].entries()) {
    const on = lamp === name[0];
    g.fillStyle = on ? (name[0] === 'red' ? '#FF5240' : '#4BE08F') : '#33443E';
    g.beginPath();
    g.arc(bx, by + 2 + n * 8, 2.9, 0, 7);
    g.fill();
  }

  if (held) {
    // "No passage": the red, white and red board used on European waterways.
    const [hx, hy] = at(gateX(j), top + 8, 0.5);
    strokeLine(g, [hx, hy + 8], [hx, hy - 8], INK, 2.4);
    for (const [n, colour] of [C.red, C.white, C.red].entries()) {
      g.fillStyle = colour;
      g.fillRect(hx - 17, hy - 30 + n * 8, 34, 8.2);
    }
    g.strokeStyle = INK;
    g.lineWidth = 1.4;
    g.strokeRect(hx - 17, hy - 30, 34, 24.2);
  }
}

const BOAT_SCALE = 1.12;

function drawBoat(g: Ctx, m: LockModel): void {
  const [cx, cy] = at(m.boatX, m.boatY, 0.5);
  g.save();
  g.translate(cx, cy);
  g.rotate(-m.boatTilt);
  g.scale(BOAT_SCALE, BOAT_SCALE);
  const p = (x: number, y: number, z: number): Point => {
    const [sx, sy] = at(x, y, z - 0.5);
    return [sx, sy];
  };
  const box = (x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, front: string, side: string, top: string) => {
    poly(g, [p(x0, y0, z0), p(x0, y1, z0), p(x0, y1, z1), p(x0, y0, z1)], side, INK, 0.9);
    poly(g, [p(x0, y1, z0), p(x1, y1, z0), p(x1, y1, z1), p(x0, y1, z1)], top, INK, 0.9);
    poly(g, [p(x0, y0, z0), p(x1, y0, z0), p(x1, y1, z0), p(x0, y1, z0)], front, INK, 0.9);
  };
  const F = 0.22;
  const B = 0.78;

  // Under water: hull and reflection together, fading with depth.
  const below = g.createLinearGradient(0, p(0, 2, F)[1], 0, p(0, -24, F)[1]);
  below.addColorStop(0, 'rgba(240,205,80,.62)');
  below.addColorStop(0.35, 'rgba(214,190,80,.34)');
  below.addColorStop(1, 'rgba(160,180,90,0)');
  poly(g, [p(-48, 1, F), p(41, 1, F), p(50, 3, 0.5), p(44, -12, 0.4), p(38, -24, F), p(-44, -24, F)], below);

  // Transom, deck, side.
  poly(g, [p(-48, 0, F), p(-48, 13, F), p(-48, 13, B), p(-48, 0, B)], C.yellowDark, INK, 1);
  poly(g, [p(-48, 13, F), p(30, 13.5, F), p(55, 18, 0.5), p(30, 13.5, B), p(-48, 13, B)], '#8E9A94', INK, 1);
  // Far bulwark.
  poly(g, [p(-48, 13, B), p(30, 13.5, B), p(55, 18, 0.5), p(55, 21, 0.5), p(30, 17, B), p(-48, 16, B)], C.yellowDark, INK, 0.8);

  // Wheelhouse.
  box(-40, -14, 0.32, 0.68, 13, 33, C.white, '#CBD5D1', '#E8EEEB');
  for (const x of [-37, -25.5]) poly(g, [p(x, 21, 0.32), p(x + 8.5, 21, 0.32), p(x + 8.5, 29, 0.32), p(x, 29, 0.32)], C.glass, INK, 0.7);
  poly(g, [p(-40, 21, 0.38), p(-40, 29, 0.38), p(-40, 29, 0.62), p(-40, 21, 0.62)], C.glass, INK, 0.7);
  box(-43, -11, 0.26, 0.74, 33, 36, INK, INK, '#33443E');
  // Mast and pennant.
  strokeLine(g, p(-20, 36, 0.5), p(-20, 53, 0.5), INK, 1.3);
  const flap = Math.sin(m.time * 3.4) * 1.6;
  poly(g, [p(-20, 52.5, 0.5), p(-32, 50.5 + flap, 0.5), p(-20, 46, 0.5)], C.white, INK, 0.7);

  // The crate is the built image. There is nothing to carry before the build.
  if (m.crate > 0.02) {
    const lift = (1 - m.crate) * 46;
    g.globalAlpha = Math.min(1, m.crate * 1.6);
    const y0 = 14 + lift;
    box(-6, 33, 0.3, 0.7, y0, y0 + 19, '#17614F', '#0F483B', '#2B7F6A');
    for (let x = -2; x < 32; x += 4.2) strokeLine(g, p(x, y0 + 2.5, 0.3), p(x, y0 + 16.5, 0.3), '#3F927C', 1);
    g.globalAlpha = 1;
  }

  // Near side of the hull with its rubbing strake.
  poly(g, [p(-48, 0, F), p(41, 0, F), p(50, 2, 0.5), p(55, 21, 0.5), p(30, 17, F), p(-48, 16, F)], C.yellow, INK, 1.1);
  poly(g, [p(-48, 0, F), p(41, 0, F), p(50, 2, 0.5), p(51, 4.6, 0.5), p(41, 3, F), p(-48, 3, F)], INK);
  strokeLine(g, p(-48, 11.5, F), p(31, 12.2, F), INK, 1.8);
  strokeLine(g, p(31, 12.2, F), p(53.6, 16, 0.5), INK, 1.8);
  strokeLine(g, p(-46, 14.2, F), p(29, 15, F), C.yellowLight, 1.2);
  // Tyres hung out as fenders.
  for (const x of [-30, -2, 24]) {
    const [tx, ty] = p(x, 6.5, F - 0.02);
    g.strokeStyle = INK;
    g.lineWidth = 2.6;
    g.beginPath();
    g.ellipse(tx, ty, 3.6, 4.2, 0, 0, 7);
    g.stroke();
  }
  g.restore();

  // A little wash along the hull when under way.
  const speed = Math.abs(m.boatV);
  if (speed > 12) {
    g.globalAlpha = Math.min(0.8, speed / 130);
    g.strokeStyle = C.white;
    g.lineWidth = 2;
    g.lineCap = 'round';
    g.beginPath();
    for (let x = -56; x <= 62; x += 4) {
      const [wx, wy] = at(m.boatX + x, m.heightAt(m.boatX + x) + 1.2 * Math.sin(x * 0.5 + m.time * 9), 0.2);
      if (x === -56) g.moveTo(wx, wy);
      else g.lineTo(wx, wy);
    }
    g.stroke();
    g.globalAlpha = 1;
  }
}

function drawFoam(g: Ctx, m: LockModel): void {
  for (let i = 0; i < CHAMBERS; i++) {
    const flow = m.flow[i]!;
    if (flow < 0.03) continue;
    const strength = Math.min(1, flow / 0.8);
    const level = m.levelAt(i);
    // The jet from the open sluice at the foot of the gate.
    const x = gateX(i + 1);
    const jet = g.createLinearGradient(x, 0, x - 120, 0);
    jet.addColorStop(0, `rgba(226,246,239,${0.3 * strength})`);
    jet.addColorStop(1, 'rgba(226,246,239,0)');
    const y = floorOf(i) + 11;
    const spread = 9 + 3 * Math.sin(m.time * 11);
    for (const w of [1, 0.6, 0.3]) {
      poly(g, [at(x, y + 1 - 5 * w), at(x, y + 1 + 5 * w), at(x - 120, y + 2 + (8 + spread) * w), at(x - 120, y + 2 - 10 * w)], jet);
    }
    // Boil on the surface above it.
    for (let n = 0; n < 16; n++) {
      const t = m.time * (0.7 + noise(n) * 0.5) + noise(n + 3) * 9;
      const phase = t % 1;
      const key = Math.floor(t) * 17 + n;
      const bx = x - 8 - noise(key) * 62 * (0.4 + phase);
      const bz = 0.08 + noise(key + 5) * 0.84;
      const [px, py] = at(bx, level + 1 + m.surfaces[i]!.at(bx / CHAMBER - i) * 0.8, bz);
      g.globalAlpha = strength * 0.85 * Math.sin(phase * Math.PI);
      g.fillStyle = '#F3FBF8';
      g.beginPath();
      g.ellipse(px, py, 3 + phase * 9, 1.6 + phase * 2.6, 0, 0, 7);
      g.fill();
    }
    g.globalAlpha = 1;
  }
  g.fillStyle = '#EAF8F3';
  for (const b of m.bubbles) {
    const left = 1 - b.age / b.life;
    const afloat = b.y >= m.levelAt(b.chamber) - 0.5;
    const [px, py] = at(b.x, b.y, afloat ? b.z : 0);
    if (b.x < gateX(b.chamber) + 4) continue;
    g.globalAlpha = Math.min(1, left * 1.6) * (afloat ? 0.8 : 0.6);
    g.beginPath();
    if (afloat) g.ellipse(px, py, b.size * 1.9, b.size * 0.7, 0, 0, 7);
    else g.arc(px, py, b.size * (0.6 + 0.4 * left), 0, 7);
    g.fill();
  }
  g.globalAlpha = 1;
}

export interface Frame {
  lamps: readonly Lamp[];
  /** Gate that is being held shut, or -1. */
  heldGate: number;
}

export function drawFrame(g: Ctx, dpr: number, view: View, structure: { image: HTMLCanvasElement; left: number; top: number; scale: number }, m: LockModel, frame: Frame): void {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, g.canvas.width, g.canvas.height);
  const s = view.scale * dpr;
  const ox = view.x * dpr;
  const oy = view.y * dpr;
  const k = s / structure.scale;
  g.drawImage(structure.image, ox + structure.left * s, oy + structure.top * s, structure.image.width * k, structure.image.height * k);
  g.setTransform(s, 0, 0, s, ox, oy);
  g.lineJoin = 'round';

  const leftEdge = -view.x / view.scale - 60;
  const rightEdge = (view.width - view.x) / view.scale + 60;
  // From the top of the stairs down, so that nearer things cover farther ones.
  for (let i = CHAMBERS; i >= -1; i--) {
    const x0 = i < 0 ? leftEdge : gateX(i);
    const x1 = i >= CHAMBERS ? Math.max(rightEdge, gateX(CHAMBERS) + 20) : gateX(i + 1);
    if (x1 < leftEdge || x0 + DEPTH_X * 3 > rightEdge || x1 <= x0) continue;
    drawWater(g, m, i, x0, x1, 'top');
    drawWater(g, m, i, x0, x1, 'face');
    if (i >= 0) drawGate(g, i, m.gate[i]!, m.levelAt(i), frame.lamps[i] ?? 'off', frame.heldGate === i);
  }
  drawFoam(g, m);
  drawBoat(g, m);
}
