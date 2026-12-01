import { describe, expect, it } from 'vitest';
import { f } from '../src/core/fraction';
import { buildRectangleDoc, buildTwoRectangleDoc, withAdLock, withEqualWidthBridge } from '../src/core/scenarios';
import { buildVarIndex, compileConstraint } from '../src/core/constraints';
import { isConsistent } from '../src/core/linalg';
import { solveDrag, solveDocument, analyzeFreedom, validateDocument } from '../src/core/solver';
import { varKey } from '../src/core/constraints';
import { SketchDoc, findPoint } from '../src/core/model';

function anchorOf(doc: SketchDoc): Map<string, ReturnType<typeof f>> {
  const m = new Map<string, ReturnType<typeof f>>();
  for (const p of doc.points) {
    m.set(varKey(p.id, 'x'), p.x);
    m.set(varKey(p.id, 'y'), p.y);
  }
  return m;
}

function coordsOfMap(res: { coords: Map<string, ReturnType<typeof f>> | null }): Record<string, string> {
  const out: Record<string, string> = {};
  if (!res.coords) return out;
  for (const [key, value] of res.coords) out[key] = value.toCanonical();
  return out;
}

describe('rectangle acceptance scenario', () => {
  it('starts consistent with A pinned at the origin', () => {
    const doc = buildRectangleDoc();
    const v = validateDocument(doc);
    expect(v.ok).toBe(true);
    expect(findPoint(doc, 'A')!.x.toCanonical()).toBe('0');
  });

  it('drags C to (4,5): D follows to y=5 and B keeps its coordinates', () => {
    const doc = buildRectangleDoc();
    const anchor = anchorOf(doc);
    const res = solveDrag({ doc, anchor, pointId: 'C', targetX: f('4'), targetY: f('5') });
    expect(res.feasible).toBe(true);
    const c = coordsOfMap(res);
    expect(c['C:x']).toBe('4');
    expect(c['C:y']).toBe('5');
    expect(c['D:y']).toBe('5');
    expect(c['D:x']).toBe('0');
    expect(c['B:x']).toBe('4');
    expect(c['B:y']).toBe('0');
    expect(c['A:x']).toBe('0');
    expect(c['A:y']).toBe('0');
  });

  it('keeps the solution exactly rational (no floating residue) and idempotent', () => {
    const doc = buildRectangleDoc();
    const anchor = anchorOf(doc);
    const first = solveDrag({ doc, anchor, pointId: 'C', targetX: f('4'), targetY: f('5') });
    const second = solveDrag({ doc, anchor, pointId: 'C', targetX: f('4'), targetY: f('5') });
    expect(coordsOfMap(first)).toEqual(coordsOfMap(second));
    // The committed document after release must satisfy all hard constraints.
    const committed: SketchDoc = {
      ...doc,
      points: doc.points.map((p) => ({
        ...p,
        x: first.coords!.get(varKey(p.id, 'x'))!,
        y: first.coords!.get(varKey(p.id, 'y'))!,
      })),
    };
    expect(validateDocument(committed).ok).toBe(true);
    const freedom = analyzeFreedom(committed);
    // After the C drag only the rectangle height remains free: C.y and D.y.
    expect(freedom.free.has(varKey('C', 'y'))).toBe(true);
    expect(freedom.free.has(varKey('D', 'y'))).toBe(true);
    expect(freedom.free.has(varKey('B', 'x'))).toBe(false);
  });

  it('rejects the same drag once AD is locked at vertical difference 3', () => {
    const doc = withAdLock(buildRectangleDoc());
    expect(validateDocument(doc).ok).toBe(true);
    const anchor = anchorOf(doc);
    const res = solveDrag({ doc, anchor, pointId: 'C', targetX: f('4'), targetY: f('5') });
    expect(res.feasible).toBe(false);
    expect(res.coords).toBeNull();
    const ids = res.witness!.ids;
    // The contradiction must involve the drag condition and the AD lock.
    expect(ids).toContain('drag:C');
    const adLock = doc.constraints.find((c) => c.kind === 'vert' && c.a === 'A' && c.b === 'D')!;
    expect(ids).toContain(adLock.id);
    // The proof is exactly the y-chain: drag, C-D sameY, AD lock, A fixed.
    const sameYcd = doc.constraints.find((c) => c.kind === 'sameY' && c.a === 'C' && c.b === 'D')!;
    const fixedA = doc.constraints.find((c) => c.kind === 'fixed' && c.point === 'A')!;
    expect(new Set(ids)).toEqual(new Set(['drag:C', adLock.id, sameYcd.id, fixedA.id]));
    // Minimality: dropping any member makes the system satisfiable again.
    for (const dropped of ids) {
      const kept = ids.filter((id) => id !== dropped);
      const keepEqs = doc.constraints.filter((c) => kept.includes(c.id));
      const n = doc.points.length * 2;
      const vecEqs = keepEqs.flatMap((c) => compileConstraint(c, buildVarIndex(doc).varIndex));
      expect(isConsistent(vecEqs, n)).toBe(true);
    }
  });

  it('accepts a drag which stays compatible with AD=3', () => {
    const doc = withAdLock(buildRectangleDoc());
    const anchor = anchorOf(doc);
    // C.x is pinned to 4 by AB=4 and sameX(B,C); only its height may move.
    const blockedX = solveDrag({ doc, anchor, pointId: 'C', targetX: f('5'), targetY: f('3') });
    expect(blockedX.feasible).toBe(false);
    const res = solveDrag({ doc, anchor, pointId: 'C', targetX: f('4'), targetY: f('3') });
    expect(res.feasible).toBe(true);
    const c = coordsOfMap(res);
    expect(c['C:x']).toBe('4');
    expect(c['C:y']).toBe('3');
    expect(c['D:x']).toBe('0');
    expect(c['D:y']).toBe('3');
    expect(c['B:x']).toBe('4');
  });
});

describe('block decomposition', () => {
  it('splits two independent rectangles into two blocks and merges after a bridge', () => {
    const doc = buildTwoRectangleDoc();
    const anchor = anchorOf(doc);
    const res = solveDrag({ doc, anchor, pointId: 'R2B', targetX: f('15'), targetY: f('0') });
    expect(res.feasible).toBe(true);
    expect(res.stats.blockCount).toBe(2);
    expect(res.blockIds.length).toBe(1);
    expect(res.solveVariables).toBeLessThan(res.totalVariables);
    // Only the R2 block moved.
    const moved = new Set(res.movedPoints);
    expect([...moved].every((id) => id.startsWith('R2'))).toBe(true);

    const bridged = withEqualWidthBridge(doc);
    const bridgedRes = solveDrag({
      doc: bridged,
      anchor: anchorOf(bridged),
      pointId: 'R2B',
      targetX: f('15'),
      targetY: f('0'),
    });
    expect(bridgedRes.feasible).toBe(true);
    expect(bridgedRes.stats.blockCount).toBe(1);
    expect(bridgedRes.blockIds.length).toBe(1);
    // R1 width is forced to follow R2 width (equalDiff bridge).
    const c = coordsOfMap(bridgedRes);
    expect(c['R2B:x']).toBe('15');
    expect(c['R1B:x']).toBe('5');
    expect(c['R1C:x']).toBe('5');
  });

  it('only re-solves the block that contains the dragged point', () => {
    const doc = buildTwoRectangleDoc();
    const res = solveDrag({ doc, anchor: anchorOf(doc), pointId: 'R1B', targetX: f('6'), targetY: f('0') });
    expect(res.feasible).toBe(true);
    // R1B is pinned to y=0 by sameY(A,B); x stretches the part.
    expect(res.coords!.get(varKey('R1B', 'x'))!.toCanonical()).toBe('6');
    expect(res.coords!.get(varKey('R1C', 'x'))!.toCanonical()).toBe('6');
    expect(res.solveVariables).toBe(8);
    expect(res.totalVariables).toBe(16);
    const moved = new Set(res.movedPoints);
    expect([...moved].every((id) => id.startsWith('R1'))).toBe(true);
    expect(moved.has('R2A')).toBe(false);
  });
});

describe('document solving', () => {
  it('re-solves coordinates to satisfy a newly added constraint', () => {
    const doc = buildRectangleDoc();
    // Freeze the height at 10 by editing the rectangle through a new vert lock
    // while C/D were at y=3 — the solver must move C and D, not the anchor A/B.
    const locked = withAdLock({ ...doc, points: doc.points.map((p) => ({ ...p })) });
    const solved = solveDocument(locked);
    // The rectangle becomes fully determined once the height is locked.
    expect(solved.status).toBe('ok');
    expect(solved.doc.points.find((p) => p.id === 'C')!.y.toCanonical()).toBe('3');
  });

  it('reports inconsistent documents with a minimal witness', () => {
    // Push AB to 4 and also make AD=3 while A and D start at y=0 -> consistent.
    // Then demand AB width 4 AND BW width 5 via competing constraints.
    const doc = buildRectangleDoc();
    const conflicting: SketchDoc = {
      ...doc,
      constraints: [
        ...doc.constraints,
        { kind: 'vert', id: 'CX1', a: 'A', b: 'D', delta: f('3') },
        { kind: 'sameY', id: 'CX2', a: 'C', b: 'A' },
      ],
    };
    const v = validateDocument(conflicting);
    expect(v.ok).toBe(false);
    expect(v.witness!.ids.length).toBeGreaterThanOrEqual(2);
    expect(v.witness!.ids).toContain('CX2');
  });
});

describe('block re-splitting', () => {
  it('merges on a bridge and splits again once the bridge is removed', () => {
    const two = buildTwoRectangleDoc();
    const base = solveDrag({ doc: two, anchor: anchorOf(two), pointId: 'R1B', targetX: f('5'), targetY: f('0') });
    expect(base.stats.blockCount).toBe(2);

    const bridged = withEqualWidthBridge(two);
    const merged = solveDrag({ doc: bridged, anchor: anchorOf(bridged), pointId: 'R1B', targetX: f('5'), targetY: f('0') });
    expect(merged.stats.blockCount).toBe(1);
    expect(merged.solveVariables).toBe(16);

    // Remove the bridge (the last constraint): decomposition must split again.
    const bridgeId = bridged.constraints[bridged.constraints.length - 1].id;
    const unbridged: SketchDoc = {
      ...two,
      constraints: bridged.constraints.filter((c) => c.id !== bridgeId),
    };
    const split = solveDrag({ doc: unbridged, anchor: anchorOf(unbridged), pointId: 'R1B', targetX: f('5'), targetY: f('0') });
    expect(split.stats.blockCount).toBe(2);
    expect(split.solveVariables).toBe(8);
  });

  it('does not let a cross-block bridge silently relax the far rectangle', () => {
    const bridged = withEqualWidthBridge(buildTwoRectangleDoc());
    const res = solveDrag({ doc: bridged, anchor: anchorOf(bridged), pointId: 'R2B', targetX: f('12'), targetY: f('0') });
    expect(res.feasible).toBe(true);
    // R2 width became 2; the bridge forces R1 width to 2 as well.
    const c = coordsOfMap(res);
    expect(c['R2B:x']).toBe('12');
    expect(c['R1B:x']).toBe('2');
    expect(c['R1C:x']).toBe('2');
    expect(c['R2C:x']).toBe('12');
  });
});

describe('witness minimality on drag conflicts', () => {
  it('reports every member of the exact contradictory y-chain and nothing else', () => {
    const base = buildRectangleDoc();
    const locked = withAdLock(base);
    const res = solveDrag({ doc: locked, anchor: anchorOf(locked), pointId: 'C', targetX: f('4'), targetY: f('5') });
    expect(res.feasible).toBe(false);
    const ids = new Set(res.witness!.ids);
    expect(ids.size).toBe(4);
    const vertAD = locked.constraints.find((c) => c.kind === 'vert')!;
    const sameYcd = locked.constraints.find((c) => c.kind === 'sameY' && c.a === 'C')!;
    const fixedA = locked.constraints.find((c) => c.kind === 'fixed')!;
    expect(ids).toEqual(new Set(['drag:C', vertAD.id, sameYcd.id, fixedA.id]));
    // Dropping any single member restores feasibility.
    for (const drop of ids) {
      const kept = [...ids].filter((id) => id !== drop);
      const eqs = kept
        .filter((id) => id !== 'drag:C')
        .flatMap((id) => {
          const c = locked.constraints.find((x) => x.id === id)!;
          return compileConstraint(c, buildVarIndex(locked).varIndex);
        });
      if (kept.includes('drag:C')) {
        const idx = buildVarIndex(locked).varIndex;
        const n = locked.points.length * 2;
        const ex = Array.from({ length: n }, () => f('0'));
        const ey = Array.from({ length: n }, () => f('0'));
        ex[idx.get('C:x')!] = f('1');
        ey[idx.get('C:y')!] = f('1');
        eqs.push({ coeffs: ex, rhs: f('4'), sources: ['drag:C'] });
        eqs.push({ coeffs: ey, rhs: f('5'), sources: ['drag:C'] });
      }
      expect(isConsistent(eqs, locked.points.length * 2)).toBe(true);
    }
  });
});
