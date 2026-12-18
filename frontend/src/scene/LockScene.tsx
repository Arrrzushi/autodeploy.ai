import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { drawFrame, drawStructure, type Lamp, type View } from './draw.ts';
import { CHAMBER, CHAMBERS, DEPTH_X, DEPTH_Y, berthX, copingOf, gateTop, gateX } from './geometry.ts';
import { LockModel, type Goal } from './model.ts';

export interface LockSceneProps {
  goal: Goal;
  lamps: readonly Lamp[];
  /** Index of the chamber whose upper gate is held shut, or -1. */
  held: number;
  /** "fit" shows the whole staircase, "follow" keeps the boat in view. */
  camera: 'fit' | 'follow';
  /** Where the low water line sits, as a share of the height. Fit only. */
  waterline?: number;
  /** Space to keep free on either side when fitting, in pixels. */
  padding?: [number, number];
  /** Change this to jump to the goal instead of sailing there. */
  jumpKey?: string | number;
  label: string;
  className?: string;
  /** One node per chamber, placed on the lockside above it. */
  signs?: readonly ReactNode[];
  /** Placed above the held gate. */
  notice?: ReactNode;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** World area the follow camera can ever show. */
const FOLLOW_LEFT = -420;
const FOLLOW_RIGHT = CHAMBERS * CHAMBER + 420;

export function LockScene(props: LockSceneProps) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const model = useRef<LockModel | null>(null);
  const latest = useRef(props);
  const wake = useRef<() => void>(() => undefined);

  useLayoutEffect(() => {
    latest.current = props;
  });

  const { camera, waterline, padding } = props;
  const [padLeft, padRight] = padding ?? [40, 40];

  // A new jump key means the page shows another moment, not the next one.
  const { jumpKey } = props;
  useLayoutEffect(() => {
    model.current ??= new LockModel();
    model.current.goal = latest.current.goal;
    model.current.settle();
    wake.current();
  }, [jumpKey]);

  useEffect(() => {
    const root = box.current!;
    const surface = canvas.current!;
    const g = surface.getContext('2d')!;
    const m = (model.current ??= new LockModel());
    const still = reducedMotion();
    let dpr = 1;
    let width = 0;
    let height = 0;
    let view: View = { scale: 1, x: 0, y: 0, width: 0, height: 0 };
    let structure: { image: HTMLCanvasElement; left: number; top: number; scale: number } | null = null;
    let eye = { x: m.boatX, y: m.boatY, ready: false };
    let frame = 0;
    let last = 0;
    let visible = true;
    let noticeSize = { text: '', width: 0, w: 0, h: 0 };

    const measure = () => {
      const size = root.getBoundingClientRect();
      width = size.width;
      height = size.height;
      if (width === 0 || height === 0) return;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      surface.width = Math.round(width * dpr);
      surface.height = Math.round(height * dpr);
      let scale: number;
      let left: number;
      let right: number;
      if (camera === 'fit') {
        scale = (width - padLeft - padRight) / (CHAMBERS * CHAMBER);
        view = { scale, x: padLeft, y: height * (waterline ?? 0.7), width, height };
        left = -view.x / scale - 40;
        right = (width - view.x) / scale + 120;
      } else {
        scale = Math.min(1.5, Math.max(1.05, height / 300));
        view = { scale, x: 0, y: 0, width, height };
        left = FOLLOW_LEFT;
        right = FOLLOW_RIGHT;
      }
      const top = -(copingOf(CHAMBERS) + DEPTH_Y * 2 + 80);
      const bottom = camera === 'fit' ? (height - view.y) / scale + 10 : 260;
      const image = document.createElement('canvas');
      image.width = Math.ceil((right - left) * scale * dpr);
      image.height = Math.ceil((bottom - top) * scale * dpr);
      const s = image.getContext('2d')!;
      s.setTransform(scale * dpr, 0, 0, scale * dpr, -left * scale * dpr, -top * scale * dpr);
      drawStructure(s, left, right, -bottom);
      structure = { image, left, top, scale: scale * dpr };
      eye.ready = false;
    };

    const follow = (dt: number) => {
      // Look a little ahead and up, where the next gate is.
      const wantX = m.boatX + width * 0.07 / view.scale;
      const wantY = m.boatY + 34;
      if (!eye.ready || still) eye = { x: wantX, y: wantY, ready: true };
      const ease = 1 - Math.exp(-dt * 3.2);
      eye.x += (wantX - eye.x) * ease;
      eye.y += (wantY - eye.y) * ease;
      view.x = width / 2 - eye.x * view.scale;
      view.y = height * 0.56 + eye.y * view.scale;
    };

    // The board goes up when the boat reaches the gate, not while it is still on its way.
    const arrived = (held: number) => held >= 0 && Math.abs(m.boatX - berthX(held)) < CHAMBER * 0.3;

    const place = () => {
      const layer = overlay.current;
      if (!layer) return;
      const { held } = latest.current;
      for (const child of layer.children) {
        const node = child as HTMLElement;
        const chamber = Number(node.dataset.chamber);
        const isNotice = node.dataset.kind === 'notice';
        const i = isNotice ? held : chamber;
        const wx = isNotice ? gateX(i + 1) + DEPTH_X * 0.5 : gateX(i) + CHAMBER * 0.59 + DEPTH_X * 1.7;
        const wy = isNotice ? gateTop(i + 1) + 34 + DEPTH_Y * 0.5 : copingOf(i) + DEPTH_Y * 1.7;
        const px = view.x + wx * view.scale;
        const py = view.y - wy * view.scale;
        node.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px)`;
        if (isNotice) {
          node.classList.toggle('up', arrived(held));
          const board = node.firstElementChild as HTMLElement | null;
          const text = board?.textContent ?? '';
          // Reading the size forces a layout, so do it only when the board changes.
          if (board && (noticeSize.text !== text || noticeSize.width !== width)) {
            noticeSize = { text, width, w: board.offsetWidth, h: board.offsetHeight };
          }
          // Near the top there is no room above the gate. Hang the board in the sky to its left.
          const lower = Math.max(0, 8 - (py - 14 - noticeSize.h));
          const aside = lower > 0 ? px - 112 * view.scale : px + 26;
          node.classList.toggle('aside', lower > 0);
          const right = Math.min(width - 12, Math.max(12 + noticeSize.w, aside));
          node.style.setProperty('--shift', `${(right - px - 26).toFixed(1)}px`);
          node.style.setProperty('--lower', `${lower.toFixed(1)}px`);
        }
      }
    };

    const draw = () => {
      if (!structure || width === 0) return;
      const { lamps, held } = latest.current;
      drawFrame(g, dpr, view, structure, m, { lamps, heldGate: arrived(held) ? held + 1 : -1 });
      place();
    };

    const tick = (now: number) => {
      frame = 0;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      m.goal = latest.current.goal;
      if (still) m.settle();
      else m.advance(dt);
      if (camera === 'follow') follow(dt);
      draw();
      if (!still) request();
    };
    const request = () => {
      if (!frame && visible && !document.hidden) frame = requestAnimationFrame(tick);
    };
    wake.current = () => {
      last = 0;
      request();
    };

    const resize = new ResizeObserver(() => {
      measure();
      wake.current();
    });
    resize.observe(root);
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? true;
      wake.current();
    });
    seen.observe(root);
    const onVisible = () => wake.current();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      seen.disconnect();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [camera, waterline, padLeft, padRight]);

  // With reduced motion there is no running loop, so each change asks for one frame.
  useEffect(() => wake.current(), [props.goal, props.lamps, props.held, props.notice]);

  return (
    <div ref={box} className={`lock ${props.className ?? ''}`}>
      <canvas ref={canvas} role="img" aria-label={props.label} />
      <div ref={overlay} className="lock-signs">
        {props.signs?.map((sign, i) => (
          <div key={i} data-chamber={i} className="lock-sign">
            {sign}
          </div>
        ))}
        {props.held >= 0 && props.notice ? (
          <div data-kind="notice" className="lock-notice">
            {props.notice}
          </div>
        ) : null}
      </div>
    </div>
  );
}
