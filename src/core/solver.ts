import { Frac, ZERO } from './fraction';
import { Equation, isConsistent, minNormSolution, minimalWitness, nullspaceBasis, rref, satisfies } from './linalg';
import {
  BlockStats,
  CompiledSystem,
  VarKey,
  blockStats,
  blocksForVars,
  compileConstraint,
  compileSystem,
  splitVar,
  varKey,
} from './constraints';
import { Constraint, SketchDoc, constraintPoints, describeConstraint, findPoint, nowIso, pointName } from './model';

export type SolveStatus = 'ok' | 'underconstrained' | 'inconsistent';

export interface WitnessDetail {
  ids: string[];
  /** Point ids each witness entry touches (drag marker maps to its point). */
  points: Map<string, string[]>;
}

export interface SolutionSummary {
  status: SolveStatus;
  witness: WitnessDetail | null;
  changedBlocks: string[];
  doc: SketchDoc;
}

function coordsOf(doc: SketchDoc): Map<VarKey, Frac> {
  const coords = new Map<VarKey, Frac>();
  for (const p of doc.points) {
    coords.set(varKey(p.id, 'x'), p.x);
    coords.set(varKey(p.id, 'y'), p.y);
  }
  return coords;
}

function docWithCoords(doc: SketchDoc, coords: Map<VarKey, Frac>): SketchDoc {
  return {
    ...doc,
    points: doc.points.map((p) => ({
      ...p,
      x: coords.get(varKey(p.id, 'x')) ?? p.x,
      y: coords.get(varKey(p.id, 'y')) ?? p.y,
    })),
    segments: doc.segments.map((s) => ({ ...s })),
    constraints: doc.constraints.map((c) => ({ ...c })),
  };
}

function equationsBySource(equations: Equation[]): Map<string, Equation[]> {
  const map = new Map<string, Equation[]>();
  for (const eq of equations) {
    for (const source of eq.sources) {
      const list = map.get(source);
      if (list) list.push(eq);
      else map.set(source, [eq]);
    }
  }
  return map;
}

export function explainWitness(system: CompiledSystem, ids: string[]): WitnessDetail {
  const points = new Map<string, string[]>();
  for (const id of ids) {
    if (id.startsWith('drag:')) points.set(id, [id.slice('drag:'.length)]);
    else {
      const c = system.sources.get(id);
      points.set(id, c ? constraintPoints(c) : []);
    }
  }
  return { ids, points };
}

function anchorVector(doc: SketchDoc, vars: VarKey[]): Frac[] {
  return vars.map((key) => {
    const { pointId, axis } = splitVar(key);
    const p = findPoint(doc, pointId);
    return p ? (axis === 'x' ? p.x : p.y) : ZERO;
  });
}

/**
 * Re-solve the whole document against all hard constraints, keeping every
 * point as close as possible to its stored coordinates. Used after structural
 * edits, imports and dimension value changes.
 */
export function solveDocument(doc: SketchDoc): SolutionSummary {
  const system = compileSystem(doc);
  const anchor = anchorVector(doc, system.vars);
  const solved = minNormSolution(system.equations, system.vars.length, anchor);
  if (!solved.ok) {
    const ids = minimalWitness(solved.witness ?? [], equationsBySource(system.equations), system.vars.length);
    return { status: 'inconsistent', witness: explainWitness(system, ids), changedBlocks: [], doc };
  }
  const x = solved.x as Frac[];
  const coords = coordsOf(doc);
  const changedBlocks = new Set<string>();
  system.vars.forEach((key, i) => {
    const { pointId, axis } = splitVar(key);
    const p = findPoint(doc, pointId);
    if (!p) return;
    const oldValue = axis === 'x' ? p.x : p.y;
    if (!oldValue.eq(x[i])) {
      const bid = system.blockOf.get(key);
      if (bid) changedBlocks.add(bid);
    }
    coords.set(key, x[i]);
  });
  const nextDoc = docWithCoords(doc, coords);
  nextDoc.updatedAt = nowIso();
  // Degrees of freedom come from the exact rank, not from a naive row count:
  // dependent rows and pinned coordinates both affect it.
  const dof = system.vars.length - rankOf(system);
  return {
    status: dof > 0 ? 'underconstrained' : 'ok',
    witness: null,
    changedBlocks: [...changedBlocks].sort(),
    doc: nextDoc,
  };
}

export interface DragSolveInput {
  doc: SketchDoc;
  /** Coordinates captured once at drag start; never mutated between frames. */
  anchor: Map<VarKey, Frac>;
  pointId: string;
  targetX: Frac;
  targetY: Frac;
}

export interface DragSolveResult {
  feasible: boolean;
  witness: WitnessDetail | null;
  movedPoints: string[];
  coords: Map<VarKey, Frac> | null;
  stats: BlockStats;
  totalVariables: number;
  blockIds: string[];
  /** Variables actually solved for this frame (touched blocks only). */
  solveVariables: number;
  timeMs: number;
}

/**
 * Solve a single drag frame. Only the block(s) containing the dragged point
 * are solved; every other block keeps its committed coordinates. The
 * transient drag equations are added to the hard constraints; the solution
 * with minimum squared displacement from the drag-start coordinates is used.
 * Nothing is committed by this function.
 */
export function solveDrag(input: DragSolveInput): DragSolveResult {
  const start = performanceNow();
  const { doc, anchor, pointId, targetX, targetY } = input;
  const system = compileSystem(doc);
  const dragId = `drag:${pointId}`;
  const dragKeys = [varKey(pointId, 'x'), varKey(pointId, 'y')];
  for (const key of dragKeys) {
    if (!system.varIndex.has(key)) throw new Error(`未知的拖动点 ${pointId}`);
  }
  const blockIds = blocksForVars(system, dragKeys);
  const stats = blockStats(system, blockIds);
  const coords = new Map<VarKey, Frac>(anchor);

  for (const bid of blockIds) {
    const block = system.blocks.get(bid);
    if (!block) continue;
    const local = new Map<VarKey, number>();
    block.vars.forEach((key, i) => local.set(key, i));
    const equations = block.equations.slice();
    const n = block.vars.length;
    // X and Y decouple into separate blocks, so each axis equation is added
    // to whichever block actually owns that variable.
    const ix = local.get(dragKeys[0]);
    const iy = local.get(dragKeys[1]);
    if (ix !== undefined) {
      const ex = Array.from({ length: n }, () => ZERO);
      ex[ix] = Frac.ONE;
      equations.push({ coeffs: ex, rhs: targetX, sources: [dragId] });
    }
    if (iy !== undefined) {
      const ey = Array.from({ length: n }, () => ZERO);
      ey[iy] = Frac.ONE;
      equations.push({ coeffs: ey, rhs: targetY, sources: [dragId] });
    }
    const anchorVec = anchorVector(doc, block.vars);
    const solved = minNormSolution(equations, n, anchorVec);
    if (!solved.ok) {
      const ids = minimalWitness(solved.witness ?? [], equationsBySource(equations), n);
      return {
        feasible: false,
        witness: explainWitness(system, ids),
        movedPoints: [],
        coords: null,
        stats,
        totalVariables: system.vars.length,
        blockIds,
        solveVariables: stats.touchedVariables,
        timeMs: performanceNow() - start,
      };
    }
    const x = solved.x as Frac[];
    block.vars.forEach((key, i) => coords.set(key, x[i]));
  }

  // Safety net: the merged result must satisfy every hard constraint exactly.
  const fullEqs: Equation[] = doc.constraints.flatMap((c) => compileConstraint(c, system.varIndex));
  const fullVector = system.vars.map((key) => coords.get(key) ?? ZERO);
  if (!satisfies(fullEqs, fullVector)) {
    throw new Error('内部错误: 拖动解没有满足全部硬约束');
  }

  const movedPoints: string[] = [];
  for (const p of doc.points) {
    for (const axis of ['x', 'y'] as const) {
      const oldValue = anchor.get(varKey(p.id, axis));
      const newValue = coords.get(varKey(p.id, axis));
      if (oldValue && newValue && !oldValue.eq(newValue)) {
        movedPoints.push(p.id);
        break;
      }
    }
  }
  return {
    feasible: true,
    witness: null,
    movedPoints,
    coords,
    stats,
    totalVariables: system.vars.length,
    blockIds,
    solveVariables: stats.touchedVariables,
    timeMs: performanceNow() - start,
  };
}

function rankOf(system: CompiledSystem): number {
  const reduced = rref(system.rows, system.rhs, system.vars.length);
  return reduced.inconsistent ? system.vars.length : reduced.rank;
}

function performanceNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  return Date.now();
}

export interface ValidationResult {
  ok: boolean;
  witness: WitnessDetail | null;
  status: SolveStatus;
  blockCount: number;
  totalVariables: number;
}

/** Exact consistency check used before committing any structural edit. */
export function validateDocument(doc: SketchDoc): ValidationResult {
  const system = compileSystem(doc);
  const reduced = rref(system.rows, system.rhs, system.vars.length, system.equations.map((e) => e.sources));
  if (!reduced.inconsistent) {
    return {
      ok: true,
      witness: null,
      status: system.vars.length > reduced.rank ? 'underconstrained' : 'ok',
      blockCount: system.blocks.size,
      totalVariables: system.vars.length,
    };
  }
  const ids = minimalWitness(
    reduced.witness ?? [],
    equationsBySource(system.equations),
    system.vars.length,
  );
  return {
    ok: false,
    witness: explainWitness(system, ids),
    status: 'inconsistent',
    blockCount: system.blocks.size,
    totalVariables: system.vars.length,
  };
}

export function isConsistentDoc(doc: SketchDoc): boolean {
  try {
    const system = compileSystem(doc);
    return isConsistent(system.equations, system.vars.length);
  } catch {
    return false;
  }
}

export interface FreedomInfo {
  /** Variables whose value is uniquely determined by the hard constraints. */
  determined: Set<VarKey>;
  /** Variables still free (at least one remaining degree of freedom). */
  free: Set<VarKey>;
  degreesOfFreedom: number;
}

/**
 * Per-variable determination analysis. A coordinate is determined when no
 * nullspace vector moves it, i.e. the system pins it exactly.
 */
export function analyzeFreedom(doc: SketchDoc): FreedomInfo {
  const system = compileSystem(doc);
  const reduced = rref(system.rows, system.rhs, system.vars.length, system.equations.map((e) => e.sources));
  const determined = new Set<VarKey>();
  const free = new Set<VarKey>();
  if (reduced.inconsistent) {
    for (const key of system.vars) free.add(key);
    return { determined, free, degreesOfFreedom: system.vars.length };
  }
  const basis = nullspaceBasis(reduced);
  system.vars.forEach((key, i) => {
    const moves = basis.some((vec) => !vec[i].isZero());
    if (moves) free.add(key);
    else determined.add(key);
  });
  return { determined, free, degreesOfFreedom: basis.length };
}

export function describePoint(doc: SketchDoc, pointId: string): string {
  const p = findPoint(doc, pointId);
  if (!p) return `缺失点 ${pointId}`;
  return `${p.name}: (${p.x.toDisplay()}, ${p.y.toDisplay()})`;
}

export function pointLabel(doc: SketchDoc, id: string): string {
  return pointName(doc, id);
}

export function constraintWitnessText(doc: SketchDoc, constraint: Constraint): string {
  return constraintPoints(constraint)
    .map((id) => pointName(doc, id))
    .join(', ');
}

export function dragWitnessText(doc: SketchDoc, detail: WitnessDetail | null): string[] {
  if (!detail) return [];
  return detail.ids.map((id) => {
    if (id.startsWith('drag:')) {
      const pid = id.slice('drag:'.length);
      return `本次拖动条件: ${pointName(doc, pid)} 等于指针目标`;
    }
    const c = doc.constraints.find((x) => x.id === id);
    return c ? `硬约束 ${id}: ${describeConstraint(doc, c)}` : id;
  });
}

export { coordsOf, docWithCoords };
