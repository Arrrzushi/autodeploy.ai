import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHAMBERS } from '../src/scene/geometry.ts';
import { LockModel } from '../src/scene/model.ts';

const FRAME = 1 / 60;

/** Runs until the goal is reached and checks the rules of a lock on every frame. */
function sail(model: LockModel, limit = 60): number {
  let t = 0;
  while (!model.atGoal && t < limit) {
    const beforeStation = model.station;
    const gates = Float32Array.from(model.gate);
    model.advance(FRAME);
    t += FRAME;
    const open = model.gate.reduce((n, g) => n + (g > 0.05 ? 1 : 0), 0);
    assert.ok(open <= 1, 'two gates open at once');
    for (let j = 0; j <= CHAMBERS; j++) {
      if (gates[j] === 0 && model.gate[j]! > 0) {
        assert.ok(Math.abs(model.levelAt(j - 1) - model.levelAt(j)) < 0.5, `gate ${j} opened on uneven water`);
      }
    }
    assert.ok(Math.abs(model.station - beforeStation) <= 1);
    assert.ok(Number.isFinite(model.boatY));
  }
  return t;
}

describe('lock', () => {
  it('lifts the boat to the top, one gate at a time', () => {
    const model = new LockModel();
    model.goal = { station: CHAMBERS, fill: 0 };
    const t = sail(model);
    assert.equal(model.station, CHAMBERS);
    assert.ok(t > 10 && t < 40, `took ${t}`);
  });
  it('stops the water part way when held, with the gate shut', () => {
    const model = new LockModel();
    model.goal = { station: 4, fill: 0 };
    model.settle();
    model.goal = { station: 4, fill: 0.6 };
    sail(model);
    for (let i = 0; i < 120; i++) model.advance(FRAME);
    assert.ok(Math.abs(model.fill[4]! - 0.6) < 0.01);
    assert.equal(model.gate[5], 0);
    assert.equal(model.flow[4], 0);
  });
  it('turns round when the goal changes half way', () => {
    const model = new LockModel();
    model.goal = { station: CHAMBERS, fill: 0 };
    for (let i = 0; i < 420; i++) model.advance(FRAME);
    model.goal = { station: 1, fill: 0.3 };
    sail(model);
    assert.equal(model.station, 1);
  });
  it('settles on the same end state it would have sailed to', () => {
    const a = new LockModel();
    const b = new LockModel();
    a.goal = b.goal = { station: 3, fill: 0.5 };
    a.settle();
    sail(b);
    for (let i = 0; i < CHAMBERS; i++) assert.ok(Math.abs(a.fill[i]! - b.fill[i]!) < 0.02);
    assert.ok(Math.abs(a.boatX - b.boatX) < 7);
  });
});
