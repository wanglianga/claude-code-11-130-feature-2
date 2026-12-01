import { describe, expect, it } from 'vitest';
import { f } from '../src/core/fraction';
import { varKey } from '../src/core/constraints';
import { buildRectangleDoc, buildTwoRectangleDoc } from '../src/core/scenarios';
import { solveDrag } from '../src/core/solver';
import {
  AppState,
  initialState,
  reducer,
  renderDoc,
} from '../src/app/reducer';
import { SketchDoc } from '../src/core/model';

function anchorOf(doc: SketchDoc): Map<string, ReturnType<typeof f>> {
  const m = new Map<string, ReturnType<typeof f>>();
  for (const p of doc.points) {
    m.set(varKey(p.id, 'x'), p.x);
    m.set(varKey(p.id, 'y'), p.y);
  }
  return m;
}

function begin(doc: SketchDoc, pointId: string): AppState {
  return reducer(initialState(doc), { type: 'beginDrag', pointId, anchor: anchorOf(doc) });
}

function frame(state: AppState, doc: SketchDoc, pointId: string, x: string, y: string): AppState {
  const drag = state.drag!;
  const result = solveDrag({ doc, anchor: drag.anchor, pointId, targetX: f(x), targetY: f(y) });
  return reducer(state, { type: 'dragFrame', token: drag.token, epoch: drag.epochAtStart, result });
}

describe('drag lifecycle', () => {
  it('previews without touching the committed doc, commits on release', () => {
    const doc = buildRectangleDoc();
    let state = begin(doc, 'C');
    state = frame(state, doc, 'C', '4', '5');
    expect(state.doc).toBe(doc);
    expect(renderDoc(state).points.find((p) => p.id === 'D')!.y.toCanonical()).toBe('5');
    expect(state.drag!.preview!.solveVariables).toBe(8);

    state = reducer(state, { type: 'endDrag', token: state.drag!.token });
    expect(state.drag).toBeNull();
    expect(state.doc.points.find((p) => p.id === 'D')!.y.toCanonical()).toBe('5');
    expect(state.past).toHaveLength(1);
    expect(state.lastDrag!.pointId).toBe('C');
  });

  it('cancel discards the preview without touching geometry or history', () => {
    const doc = buildRectangleDoc();
    let state = begin(doc, 'C');
    state = frame(state, doc, 'C', '4', '5');
    state = reducer(state, { type: 'cancelDrag', reason: '已取消拖动' });
    expect(state.drag).toBeNull();
    expect(state.doc).toBe(doc);
    expect(state.past).toHaveLength(0);
    expect(state.message!.text).toBe('已取消拖动');
  });

  it('blocks an infeasible drag, keeps the original shape and commits nothing', () => {
    const doc = buildRectangleDoc();
    const locked: SketchDoc = {
      ...doc,
      constraints: [...doc.constraints, { kind: 'vert', id: 'CX', a: 'A', b: 'D', delta: f('3') }],
    };
    let state = begin(locked, 'C');
    state = frame(state, locked, 'C', '4', '5');
    expect(state.drag!.preview).toBeNull();
    expect(state.drag!.blocked!.ids).toContain('drag:C');
    // The rendered doc must still be the untouched original.
    expect(renderDoc(state)).toBe(locked);
    state = reducer(state, { type: 'endDrag', token: state.drag!.token });
    expect(state.doc).toBe(locked);
    expect(state.past).toHaveLength(0);
    expect(state.message!.kind).toBe('warn');
    expect(state.message!.witness!.ids).toContain('CX');
  });

  it('drops an async frame that lands after a commit (stale result)', () => {
    const doc = buildRectangleDoc();
    let state = begin(doc, 'C');
    const stale = state.drag!;
    const staleResult = solveDrag({ doc, anchor: stale.anchor, pointId: 'C', targetX: f('4'), targetY: f('5') });
    state = reducer(state, { type: 'commit', doc: { ...doc, name: 'renamed' }, label: '改名' });
    const after = reducer(state, {
      type: 'dragFrame',
      token: stale.token,
      epoch: stale.epochAtStart,
      result: staleResult,
    });
    expect(after.drag).toBeNull();
    expect(after.doc.points.find((p) => p.id === 'D')!.y.toCanonical()).toBe('3');
  });

  it('drops a frame from an older drag token after cancel + restart', () => {
    const doc = buildRectangleDoc();
    let state = begin(doc, 'C');
    const first = state.drag!;
    const firstResult = solveDrag({ doc, anchor: first.anchor, pointId: 'C', targetX: f('4'), targetY: f('5') });
    state = reducer(state, { type: 'cancelDrag' });
    state = reducer(state, { type: 'beginDrag', pointId: 'B', anchor: anchorOf(doc) });
    const after = reducer(state, {
      type: 'dragFrame',
      token: first.token,
      epoch: first.epochAtStart,
      result: firstResult,
    });
    expect(after.drag!.preview).toBeNull();
    expect(after.drag!.pointId).toBe('B');
  });

  it('a late endDrag from a cancelled drag cannot commit', () => {
    const doc = buildRectangleDoc();
    let state = begin(doc, 'C');
    const token = state.drag!.token;
    state = frame(state, doc, 'C', '4', '5');
    state = reducer(state, { type: 'cancelDrag' });
    state = reducer(state, { type: 'endDrag', token });
    expect(state.doc).toBe(doc);
    expect(state.past).toHaveLength(0);
  });

  it('applies the final frame solved from the drag-start anchor (no drift)', () => {
    const doc = buildRectangleDoc();
    let state = begin(doc, 'C');
    for (const [x, y] of [['4.3', '4.1'], ['4.1', '4.9'], ['4', '5']] as const) {
      state = frame(state, doc, 'C', x, y);
    }
    state = reducer(state, { type: 'endDrag', token: state.drag!.token });
    expect(state.doc.points.find((p) => p.id === 'D')!.y.toCanonical()).toBe('5');
    expect(state.doc.points.find((p) => p.id === 'C')!.x.toCanonical()).toBe('4');
    expect(state.doc.points.find((p) => p.id === 'D')!.x.toCanonical()).toBe('0');
  });

  it('a restore mid-drag invalidates the in-flight frame', () => {
    const doc = buildRectangleDoc();
    let state = begin(doc, 'C');
    const stale = state.drag!;
    const staleResult = solveDrag({ doc, anchor: stale.anchor, pointId: 'C', targetX: f('4'), targetY: f('5') });
    const other = buildTwoRectangleDoc();
    state = reducer(state, { type: 'restore', doc: other, label: '加载其它工程' });
    const after = reducer(state, {
      type: 'dragFrame',
      token: stale.token,
      epoch: stale.epochAtStart,
      result: staleResult,
    });
    expect(after.drag).toBeNull();
    expect(after.doc.id).toBe(other.id);
  });

  it('undo after a committed drag restores the pre-drag shape', () => {
    const doc = buildRectangleDoc();
    let state = begin(doc, 'C');
    state = frame(state, doc, 'C', '4', '5');
    state = reducer(state, { type: 'endDrag', token: state.drag!.token });
    state = reducer(state, { type: 'undo' });
    expect(state.doc.points.find((p) => p.id === 'D')!.y.toCanonical()).toBe('3');
    state = reducer(state, { type: 'redo' });
    expect(state.doc.points.find((p) => p.id === 'D')!.y.toCanonical()).toBe('5');
  });

  it('undo during a drag cancels it rather than committing', () => {
    const doc = buildRectangleDoc();
    let state = begin(doc, 'C');
    state = frame(state, doc, 'C', '4', '5');
    const token = state.drag!.token;
    state = reducer(state, { type: 'undo' });
    expect(state.drag).toBeNull();
    state = reducer(state, { type: 'endDrag', token });
    expect(state.doc.points.find((p) => p.id === 'D')!.y.toCanonical()).toBe('3');
    expect(state.past).toHaveLength(0);
  });
});

describe('exact rational drag entry', () => {
  it('runs the same preview/commit pipeline as a pointer drag', () => {
    const doc = buildRectangleDoc();
    const anchor = anchorOf(doc);
    let state = reducer(initialState(doc), { type: 'beginDrag', pointId: 'C', anchor });
    const drag = state.drag!;
    const result = solveDrag({ doc, anchor, pointId: 'C', targetX: f('4'), targetY: f('5') });
    state = reducer(state, { type: 'dragFrame', token: drag.token, epoch: drag.epochAtStart, result });
    state = reducer(state, { type: 'endDrag', token: drag.token });
    expect(state.doc.points.find((p) => p.id === 'C')!.y.toCanonical()).toBe('5');
    expect(state.doc.points.find((p) => p.id === 'D')!.y.toCanonical()).toBe('5');
  });

  it('a mid-flight document edit invalidates queued frames until the next commit', () => {
    const doc = buildRectangleDoc();
    let state = begin(doc, 'C');
    const stale = state.drag!;
    const staleResult = solveDrag({ doc, anchor: stale.anchor, pointId: 'C', targetX: f('4'), targetY: f('5') });
    // Changing a dimension is a commit; it must cancel the pending drag.
    const changed: SketchDoc = {
      ...doc,
      constraints: doc.constraints.map((c) => (c.id === 'C6' ? { ...c, delta: f('6') } : c)),
    };
    state = reducer(state, { type: 'commit', doc: changed, label: '修改尺寸 C6 = 6' });
    state = reducer(state, { type: 'dragFrame', token: stale.token, epoch: stale.epochAtStart, result: staleResult });
    expect(state.drag).toBeNull();
    expect(state.doc.constraints.find((c) => c.id === 'C6')!.kind).toBe('horiz');
  });
});
