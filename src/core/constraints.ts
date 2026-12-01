import { Frac, ONE, ZERO } from './fraction';
import type { Equation } from './linalg';
import type { Axis, Constraint, SketchDoc } from './model';

/**
 * Constraint compilation and block decomposition.
 *
 * Every hard constraint becomes one linear equation. Variables are named by
 * (point id, axis); the union-find below groups variables that share a
 * constraint so a drag only re-solves the block it touches.
 */

export type VarKey = string;

export function varKey(pointId: string, axis: Axis): VarKey {
  return `${pointId}:${axis}`;
}

export function splitVar(key: VarKey): { pointId: string; axis: Axis } {
  const idx = key.lastIndexOf(':');
  return { pointId: key.slice(0, idx), axis: key.slice(idx + 1) as Axis };
}

/**
 * The constraint as dense equations over a variable list. `fixed` pins both
 * coordinates, so it compiles to two equations that share the constraint id.
 */
export function compileConstraint(c: Constraint, vars: Map<VarKey, number>): Equation[] {
  const make = (): Frac[] => Array.from({ length: vars.size }, () => ZERO);
  const bump = (coeffs: Frac[], key: VarKey, value: Frac) => {
    const idx = vars.get(key);
    if (idx === undefined) return;
    coeffs[idx] = coeffs[idx].add(value);
  };
  switch (c.kind) {
    case 'fixed': {
      const cx = make();
      bump(cx, varKey(c.point, 'x'), ONE);
      const cy = make();
      bump(cy, varKey(c.point, 'y'), ONE);
      return [
        { coeffs: cx, rhs: c.x, sources: [c.id] },
        { coeffs: cy, rhs: c.y, sources: [c.id] },
      ];
    }
    case 'sameX': {
      const coeffs = make();
      bump(coeffs, varKey(c.a, 'x'), ONE);
      bump(coeffs, varKey(c.b, 'x'), ONE.neg());
      return [{ coeffs, rhs: ZERO, sources: [c.id] }];
    }
    case 'sameY': {
      const coeffs = make();
      bump(coeffs, varKey(c.a, 'y'), ONE);
      bump(coeffs, varKey(c.b, 'y'), ONE.neg());
      return [{ coeffs, rhs: ZERO, sources: [c.id] }];
    }
    case 'horiz': {
      const coeffs = make();
      bump(coeffs, varKey(c.b, 'x'), ONE);
      bump(coeffs, varKey(c.a, 'x'), ONE.neg());
      return [{ coeffs, rhs: c.delta, sources: [c.id] }];
    }
    case 'vert': {
      const coeffs = make();
      bump(coeffs, varKey(c.b, 'y'), ONE);
      bump(coeffs, varKey(c.a, 'y'), ONE.neg());
      return [{ coeffs, rhs: c.delta, sources: [c.id] }];
    }
    case 'equalDiff': {
      const coeffs = make();
      bump(coeffs, varKey(c.b, c.axis), ONE);
      bump(coeffs, varKey(c.a, c.axis), ONE.neg());
      bump(coeffs, varKey(c.d, c.axis), ONE.neg());
      bump(coeffs, varKey(c.c, c.axis), ONE);
      return [{ coeffs, rhs: ZERO, sources: [c.id] }];
    }
    default:
      throw new Error('未知约束类型');
  }
}

/**
 * A `fixed` constraint pins two variables, so it lowers the rank of the
 * coordinate space itself rather than adding an independent relation.
 */
export function fixedVars(c: Constraint, vars: Map<VarKey, number>): number[] | null {
  if (c.kind !== 'fixed') return null;
  const x = vars.get(varKey(c.point, 'x'));
  const y = vars.get(varKey(c.point, 'y'));
  return x === undefined || y === undefined ? null : [x, y];
}

export interface CompiledBlock {
  id: string;
  vars: VarKey[];
  equations: Equation[];
  rows: Frac[][];
  rhs: Frac[];
}

export interface CompiledSystem {
  vars: VarKey[];
  varIndex: Map<VarKey, number>;
  equations: Equation[];
  rows: Frac[][];
  rhs: Frac[];
  sources: Map<string, Constraint>;
  /** variable key -> block id */
  blockOf: Map<VarKey, string>;
  blocks: Map<string, CompiledBlock>;
}

export function buildVarIndex(doc: SketchDoc): { vars: VarKey[]; varIndex: Map<VarKey, number> } {
  const vars: VarKey[] = [];
  for (const p of doc.points) {
    vars.push(varKey(p.id, 'x'));
    vars.push(varKey(p.id, 'y'));
  }
  const varIndex = new Map<VarKey, number>();
  vars.forEach((key, i) => varIndex.set(key, i));
  return { vars, varIndex };
}

/**
 * Blocks: connected components of variables joined by any constraint that
 * mentions both (each constraint's variables are chained together).
 */
export function computeBlocks(doc: SketchDoc, vars: VarKey[]): Map<VarKey, string> {
  const parent = new Map<VarKey, VarKey>();
  const find = (x: VarKey): VarKey => {
    let cur = x;
    while (parent.get(cur) !== cur) cur = parent.get(cur) as VarKey;
    let root = cur;
    cur = x;
    while (parent.get(cur) !== root) {
      const nextParent = parent.get(cur) as VarKey;
      parent.set(cur, root);
      cur = nextParent;
    }
    return root;
  };
  const union = (a: VarKey, b: VarKey) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const key of vars) parent.set(key, key);
  // A point's x and y are one rigid entity for block-reporting purposes: a
  // part is re-solved as a whole even when its x/y equations happen to
  // decouple numerically.
  for (const p of doc.points) union(varKey(p.id, 'x'), varKey(p.id, 'y'));
  for (const c of doc.constraints) {
    const keys = constraintVarKeys(c);
    for (let i = 1; i < keys.length; i += 1) union(keys[0], keys[i]);
  }
  const byRoot = new Map<VarKey, VarKey[]>();
  for (const key of vars) {
    const root = find(key);
    const list = byRoot.get(root);
    if (list) list.push(key);
    else byRoot.set(root, [key]);
  }
  const blockOf = new Map<VarKey, string>();
  const roots = [...byRoot.keys()].sort();
  for (const root of roots) {
    const members = (byRoot.get(root) as VarKey[]).slice().sort();
    const id = `B:${members[0]}`;
    for (const key of members) blockOf.set(key, id);
  }
  return blockOf;
}

export function constraintVarKeys(c: Constraint): VarKey[] {
  switch (c.kind) {
    case 'fixed':
      return [varKey(c.point, 'x'), varKey(c.point, 'y')];
    case 'sameX':
      return [varKey(c.a, 'x'), varKey(c.b, 'x')];
    case 'sameY':
      return [varKey(c.a, 'y'), varKey(c.b, 'y')];
    case 'horiz':
      return [varKey(c.a, 'x'), varKey(c.b, 'x')];
    case 'vert':
      return [varKey(c.a, 'y'), varKey(c.b, 'y')];
    case 'equalDiff':
      return [varKey(c.a, c.axis), varKey(c.b, c.axis), varKey(c.c, c.axis), varKey(c.d, c.axis)];
    default:
      return [];
  }
}

export function compileSystem(doc: SketchDoc): CompiledSystem {
  const { vars, varIndex } = buildVarIndex(doc);
  // An unknown point id must never silently drop a constraint's influence.
  for (const c of doc.constraints) {
    for (const key of constraintVarKeys(c)) {
      if (!varIndex.has(key)) throw new Error(`约束 ${c.id} 引用了不存在的变量 ${key}`);
    }
  }
  const equations: Equation[] = [];
  for (const c of doc.constraints) equations.push(...compileConstraint(c, varIndex));
  const rows = equations.map((e) => e.coeffs);
  const rhs = equations.map((e) => e.rhs);
  const sources = new Map<string, Constraint>();
  for (const c of doc.constraints) sources.set(c.id, c);
  const blockOf = computeBlocks(doc, vars);
  const blocks = new Map<string, CompiledBlock>();
  for (const key of vars) {
    const id = blockOf.get(key) as string;
    let block = blocks.get(id);
    if (!block) {
      block = { id, vars: [], equations: [], rows: [], rhs: [] };
      blocks.set(id, block);
    }
    block.vars.push(key);
  }
  for (const c of doc.constraints) {
    const keys = constraintVarKeys(c);
    if (keys.length === 0) continue;
    const id = blockOf.get(keys[0]);
    if (!id) continue;
    const block = blocks.get(id);
    if (!block) continue;
    const local = new Map<VarKey, number>();
    block.vars.forEach((key, i) => local.set(key, i));
    for (const eq of compileConstraint(c, local)) {
      block.equations.push(eq);
      block.rows.push(eq.coeffs);
      block.rhs.push(eq.rhs);
    }
  }
  return { vars, varIndex, equations, rows, rhs, sources, blockOf, blocks };
}

export interface BlockStats {
  blockCount: number;
  totalVariables: number;
  touchedBlocks: string[];
  touchedVariables: number;
  totalConstraints: number;
  totalEquations: number;
  touchedEquations: number;
}

export function blockStats(system: CompiledSystem, touchedBlockIds?: string[]): BlockStats {
  const touched = new Set(touchedBlockIds ?? []);
  let touchedVariables = 0;
  let touchedEquations = 0;
  for (const id of touched) {
    const block = system.blocks.get(id);
    if (!block) continue;
    touchedVariables += new Set(block.vars).size;
    touchedEquations += block.equations.length;
  }
  return {
    blockCount: system.blocks.size,
    totalVariables: system.vars.length,
    touchedBlocks: [...touched].sort(),
    touchedVariables,
    totalConstraints: system.sources.size,
    totalEquations: system.equations.length,
    touchedEquations,
  };
}

/** Blocks containing any of the given variable keys. */
export function blocksForVars(system: CompiledSystem, keys: VarKey[]): string[] {
  const ids = new Set<string>();
  for (const key of keys) {
    const id = system.blockOf.get(key);
    if (id) ids.add(id);
  }
  return [...ids].sort();
}
