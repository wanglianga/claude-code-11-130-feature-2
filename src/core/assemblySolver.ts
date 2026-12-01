import { Frac, ZERO } from './fraction';
import { Equation, minNormSolution, minimalWitness } from './linalg';
import {
  AssemblyConstraint,
  AssemblyDoc,
  AssemblyInstance,
  InterfaceRef,
  SolveMethod,
  findInstance,
  instanceVersion,
  resolveInterface,
  summaryScope,
  verifyProvenance,
} from './assembly';
import type { AssemblyIssue } from './assembly';

/**
 * Assembly solving.
 *
 * INVARIANT: before any assembly variable is touched, each instance's local
 * shape has already been frozen by its template version. The only assembly
 * variables are per-instance translations (and, in the interface method,
 * per-instance interface world coordinates that back-substitute to them).
 * Assembly constraints therefore can never feed back into a template's
 * internal shape.
 *
 * Two strategies, both honouring that invariant and both yielding the same
 * translations:
 *
 *  - `global`: solve every instance's translation (tx, ty) in one system. It
 *    is simple to audit as a whole but repeats the internal relations of
 *    identical parts once per instance (`internalEquationsRepeated`).
 *
 *  - `interface`: reuse each distinct frozen summary (parametric internal
 *    equation digest) once, then solve over per-instance interface world
 *    coordinates with the rigid interface relations explicitly retained. Each
 *    translation is back-substituted as (interface world − interface local).
 *    Interfaces are carried as full coordinates, never a bounding box.
 */

export interface AssemblySolution {
  ok: boolean;
  method: SolveMethod;
  tx: Map<string, Frac>;
  ty: Map<string, Frac>;
  /** Assembly variables solved (per axis totals). */
  variables: number;
  equations: number;
  /** Internal template equations the method stands in for. */
  internalEquationsRepeated: number;
  /** Distinct frozen summaries collapsed / reused (interface method). */
  distinctSummaries: number;
  /** Interface world-coordinate variables per axis (interface method). */
  interfaceVariables: number;
  moved: string[];
  issues: AssemblyIssue[];
  witness?: string[];
}

interface AxisBlock {
  vars: string[];
  varIndex: Map<string, number>;
  equations: Equation[];
}

function makeAxisBlock(vars: string[]): AxisBlock {
  const varIndex = new Map<string, number>();
  vars.forEach((v, i) => varIndex.set(v, i));
  return { vars, varIndex, equations: [] };
}

function tag(kind: string, id: string): string {
  return `${kind}:${id}`;
}

function internalEquationTotals(doc: AssemblyDoc): { total: number; distinct: number } {
  const scope = summaryScope(doc);
  let total = 0;
  for (const g of scope.groups) {
    const inst = doc.instances.find((i) => i.id === g.instances[0]);
    const version = inst ? instanceVersion(doc, inst) : undefined;
    total += (version ? version.summary.internalEquationCount : 0) * g.instances.length;
  }
  return { total, distinct: scope.groups.length };
}

const instOfVar = (v: string): string => v.slice(0, v.lastIndexOf(':'));

// ---------------------------------------------------------------------------
// Global elimination
// ---------------------------------------------------------------------------

function solveGlobal(doc: AssemblyDoc): AssemblySolution {
  const issues: AssemblyIssue[] = [];
  const ids = doc.instances.map((i) => i.id);
  const blocks = {
    x: makeAxisBlock(ids.map((id) => `${id}:x`)),
    y: makeAxisBlock(ids.map((id) => `${id}:y`)),
  };

  const compileAxis = (axis: 'x' | 'y') => {
    const block = axis === 'x' ? blocks.x : blocks.y;
    const n = block.vars.length;
    const make = () => Array.from({ length: n }, () => ZERO);
    const add = (coeffs: Frac[], key: string, value: Frac) => {
      const i = block.varIndex.get(key);
      if (i === undefined) return;
      coeffs[i] = coeffs[i].add(value);
    };
    const varOf = (instId: string) => `${instId}:${axis}`;
    for (const c of doc.constraints) {
      if (c.kind === 'pin') {
        const coeffs = make();
        add(coeffs, varOf(c.instance), Frac.ONE);
        block.equations.push({ coeffs, rhs: axis === 'x' ? c.tx : c.ty, sources: [tag('pin', c.id)] });
        continue;
      }
      if (c.kind === 'sameX' && axis === 'x') {
        const a = resolveInterface(doc, c.a);
        const b = resolveInterface(doc, c.b);
        if ('error' in a) { issues.push(a.error); continue; }
        if ('error' in b) { issues.push(b.error); continue; }
        const coeffs = make();
        add(coeffs, varOf(c.a.instance), Frac.ONE);
        add(coeffs, varOf(c.b.instance), Frac.ONE.neg());
        // (localA + tA) = (localB + tB) -> tA - tB = localB - localA
        block.equations.push({ coeffs, rhs: b.x.sub(a.x), sources: [tag('sameX', c.id)] });
        continue;
      }
      if (c.kind === 'sameY' && axis === 'y') {
        const a = resolveInterface(doc, c.a);
        const b = resolveInterface(doc, c.b);
        if ('error' in a) { issues.push(a.error); continue; }
        if ('error' in b) { issues.push(b.error); continue; }
        const coeffs = make();
        add(coeffs, varOf(c.a.instance), Frac.ONE);
        add(coeffs, varOf(c.b.instance), Frac.ONE.neg());
        block.equations.push({ coeffs, rhs: b.y.sub(a.y), sources: [tag('sameY', c.id)] });
        continue;
      }
      if (c.kind === 'horiz' && axis === 'x') {
        const a = resolveInterface(doc, c.a);
        const b = resolveInterface(doc, c.b);
        if ('error' in a) { issues.push(a.error); continue; }
        if ('error' in b) { issues.push(b.error); continue; }
        const coeffs = make();
        add(coeffs, varOf(c.b.instance), Frac.ONE);
        add(coeffs, varOf(c.a.instance), Frac.ONE.neg());
        // (localB + tB) - (localA + tA) = delta -> tB - tA = delta + localA - localB
        block.equations.push({ coeffs, rhs: c.delta.add(a.x).sub(b.x), sources: [tag('horiz', c.id)] });
        continue;
      }
      if (c.kind === 'vert' && axis === 'y') {
        const a = resolveInterface(doc, c.a);
        const b = resolveInterface(doc, c.b);
        if ('error' in a) { issues.push(a.error); continue; }
        if ('error' in b) { issues.push(b.error); continue; }
        const coeffs = make();
        add(coeffs, varOf(c.b.instance), Frac.ONE);
        add(coeffs, varOf(c.a.instance), Frac.ONE.neg());
        block.equations.push({ coeffs, rhs: c.delta.add(a.y).sub(b.y), sources: [tag('vert', c.id)] });
      }
    }
  };
  compileAxis('x');
  compileAxis('y');

  const tx = new Map<string, Frac>();
  const ty = new Map<string, Frac>();
  for (const axis of ['x', 'y'] as const) {
    const block = axis === 'x' ? blocks.x : blocks.y;
    const anchor = block.vars.map((v) => {
      const inst = findInstance(doc, instOfVar(v));
      return inst ? (axis === 'x' ? inst.tx : inst.ty) : ZERO;
    });
    const solved = minNormSolution(block.equations, block.vars.length, anchor);
    if (!solved.ok) {
      const witness = shrinkWitness(block, solved.witness ?? []);
      return failSolution(doc, 'global', blocks, witness, issues, axis);
    }
    const x = solved.x as Frac[];
    block.vars.forEach((v, i) => {
      if (axis === 'x') tx.set(instOfVar(v), x[i]);
      else ty.set(instOfVar(v), x[i]);
    });
  }

  const counts = internalEquationTotals(doc);
  const moved = movedInstances(doc, tx, ty);
  return {
    ok: issues.length === 0,
    method: 'global',
    tx,
    ty,
    variables: blocks.x.vars.length + blocks.y.vars.length,
    equations: blocks.x.equations.length + blocks.y.equations.length,
    internalEquationsRepeated: counts.total,
    distinctSummaries: counts.distinct,
    interfaceVariables: 0,
    moved,
    issues,
  };
}

// ---------------------------------------------------------------------------
// Interface elimination
// ---------------------------------------------------------------------------

function solveInterface(doc: AssemblyDoc): AssemblySolution {
  const issues: AssemblyIssue[] = [];

  // Reuse one summary per distinct frozen version; interface variables are
  // still per (instance, interface) so distinct placements stay independent.
  const ifaceVars = (axis: 'x' | 'y'): string[] => {
    const out: string[] = [];
    for (const inst of doc.instances) {
      const version = instanceVersion(doc, inst);
      if (!version) continue;
      for (const f of version.summary.interfaces) out.push(`${inst.id}.${f.name}:${axis}`);
    }
    return out;
  };
  const blocks = { x: makeAxisBlock(ifaceVars('x')), y: makeAxisBlock(ifaceVars('y')) };

  const compileAxis = (axis: 'x' | 'y') => {
    const block = axis === 'x' ? blocks.x : blocks.y;
    const n = block.vars.length;
    const make = () => Array.from({ length: n }, () => ZERO);
    const add = (coeffs: Frac[], key: string, value: Frac) => {
      const i = block.varIndex.get(key);
      if (i === undefined) return;
      coeffs[i] = coeffs[i].add(value);
    };
    const varOf = (instId: string, iface: string) => `${instId}.${iface}:${axis}`;
    const resolveOnAxis = (ref: InterfaceRef) => {
      const r = resolveInterface(doc, ref);
      if ('error' in r) { issues.push(r.error); return null; }
      return r;
    };

    // 1) Rigid interface relations: all interfaces of one instance move
    //    together. world(iface_k) - world(iface_0) = local_k - local_0. These
    //    are the "完整保留的接口关系" — not a bounding box.
    for (const inst of doc.instances) {
      const version = instanceVersion(doc, inst);
      if (!version || version.summary.interfaces.length < 2) continue;
      const base = version.summary.interfaces[0];
      for (let k = 1; k < version.summary.interfaces.length; k += 1) {
        const other = version.summary.interfaces[k];
        const coeffs = make();
        add(coeffs, varOf(inst.id, other.name), Frac.ONE);
        add(coeffs, varOf(inst.id, base.name), Frac.ONE.neg());
        const localDelta = axis === 'x' ? other.x.sub(base.x) : other.y.sub(base.y);
        block.equations.push({ coeffs, rhs: localDelta, sources: [tag('rigid', inst.id)] });
      }
    }

    // 2) Assembly constraints over interface world coordinates.
    for (const c of doc.constraints) {
      if (c.kind === 'pin') {
        const inst = findInstance(doc, c.instance);
        const version = inst ? instanceVersion(doc, inst) : undefined;
        if (!inst || !version) continue;
        const first = version.summary.interfaces[0];
        if (!first) continue;
        const coeffs = make();
        add(coeffs, varOf(inst.id, first.name), Frac.ONE);
        const localFirst = axis === 'x' ? first.x : first.y;
        const t = axis === 'x' ? c.tx : c.ty;
        block.equations.push({ coeffs, rhs: localFirst.add(t), sources: [tag('pin', c.id)] });
        continue;
      }
      if (c.kind === 'sameX' && axis === 'x') {
        const a = resolveOnAxis(c.a);
        const b = resolveOnAxis(c.b);
        if (!a || !b) continue;
        const coeffs = make();
        add(coeffs, varOf(c.a.instance, a.name), Frac.ONE);
        add(coeffs, varOf(c.b.instance, b.name), Frac.ONE.neg());
        block.equations.push({ coeffs, rhs: ZERO, sources: [tag('sameX', c.id)] });
        continue;
      }
      if (c.kind === 'sameY' && axis === 'y') {
        const a = resolveOnAxis(c.a);
        const b = resolveOnAxis(c.b);
        if (!a || !b) continue;
        const coeffs = make();
        add(coeffs, varOf(c.a.instance, a.name), Frac.ONE);
        add(coeffs, varOf(c.b.instance, b.name), Frac.ONE.neg());
        block.equations.push({ coeffs, rhs: ZERO, sources: [tag('sameY', c.id)] });
        continue;
      }
      if (c.kind === 'horiz' && axis === 'x') {
        const a = resolveOnAxis(c.a);
        const b = resolveOnAxis(c.b);
        if (!a || !b) continue;
        const coeffs = make();
        add(coeffs, varOf(c.b.instance, b.name), Frac.ONE);
        add(coeffs, varOf(c.a.instance, a.name), Frac.ONE.neg());
        block.equations.push({ coeffs, rhs: c.delta, sources: [tag('horiz', c.id)] });
        continue;
      }
      if (c.kind === 'vert' && axis === 'y') {
        const a = resolveOnAxis(c.a);
        const b = resolveOnAxis(c.b);
        if (!a || !b) continue;
        const coeffs = make();
        add(coeffs, varOf(c.b.instance, b.name), Frac.ONE);
        add(coeffs, varOf(c.a.instance, a.name), Frac.ONE.neg());
        block.equations.push({ coeffs, rhs: c.delta, sources: [tag('vert', c.id)] });
      }
    }
  };
  compileAxis('x');
  compileAxis('y');

  // Anchor interface world coordinates to the pre-edit state, so an
  // underconstrained system takes the minimum-square translation displacement.
  const anchorAxis = (axis: 'x' | 'y'): Frac[] => {
    const vars = axis === 'x' ? blocks.x.vars : blocks.y.vars;
    return vars.map((v) => {
      const dot = v.lastIndexOf('.');
      const colon = v.lastIndexOf(':');
      const instId = v.slice(0, dot);
      const ifaceName = v.slice(dot + 1, colon);
      const inst = findInstance(doc, instId);
      const version = inst ? instanceVersion(doc, inst) : undefined;
      const iface = version?.summary.interfaces.find((f) => f.name === ifaceName);
      if (!inst || !iface) return ZERO;
      const t = axis === 'x' ? inst.tx : inst.ty;
      return (axis === 'x' ? iface.x : iface.y).add(t);
    });
  };

  const tx = new Map<string, Frac>();
  const ty = new Map<string, Frac>();
  for (const axis of ['x', 'y'] as const) {
    const block = axis === 'x' ? blocks.x : blocks.y;
    const solved = minNormSolution(block.equations, block.vars.length, anchorAxis(axis));
    if (!solved.ok) {
      const witness = shrinkWitness(block, solved.witness ?? []);
      return failSolution(doc, 'interface', blocks, witness, issues, axis);
    }
    const x = solved.x as Frac[];
    const world = new Map<string, Frac>();
    block.vars.forEach((v, i) => world.set(v, x[i]));
    // 3) Back-substitute: translation = interface world − interface local.
    for (const inst of doc.instances) {
      const version = instanceVersion(doc, inst);
      if (!version || version.summary.interfaces.length === 0) continue;
      const first = version.summary.interfaces[0];
      const key = `${inst.id}.${first.name}:${axis}`;
      const w = world.get(key);
      if (!w) continue;
      if (axis === 'x') tx.set(inst.id, w.sub(first.x));
      else ty.set(inst.id, w.sub(first.y));
    }
  }

  const counts = internalEquationTotals(doc);
  const moved = movedInstances(doc, tx, ty);
  return {
    ok: issues.length === 0,
    method: 'interface',
    tx,
    ty,
    variables: blocks.x.vars.length + blocks.y.vars.length,
    equations: blocks.x.equations.length + blocks.y.equations.length,
    internalEquationsRepeated: counts.distinct,
    distinctSummaries: counts.distinct,
    interfaceVariables: blocks.x.vars.length,
    moved,
    issues,
  };
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function shrinkWitness(block: AxisBlock, witness: string[]): string[] {
  const bySource = new Map<string, Equation[]>();
  for (const eq of block.equations) {
    for (const s of eq.sources) {
      const list = bySource.get(s);
      if (list) list.push(eq);
      else bySource.set(s, [eq]);
    }
  }
  return minimalWitness(witness, bySource, block.vars.length);
}

function failSolution(
  doc: AssemblyDoc,
  method: SolveMethod,
  blocks: { x: AxisBlock; y: AxisBlock },
  witness: string[],
  issues: AssemblyIssue[],
  axis: 'x' | 'y',
): AssemblySolution {
  const located = locateWitness(doc, witness, axis);
  const counts = internalEquationTotals(doc);
  return {
    ok: false,
    method,
    tx: new Map(),
    ty: new Map(),
    variables: blocks.x.vars.length + blocks.y.vars.length,
    equations: blocks.x.equations.length + blocks.y.equations.length,
    internalEquationsRepeated: method === 'global' ? counts.total : counts.distinct,
    distinctSummaries: counts.distinct,
    interfaceVariables: method === 'interface' ? blocks.x.vars.length : 0,
    moved: [],
    issues: [...issues, ...located],
    witness,
  };
}

function movedInstances(doc: AssemblyDoc, tx: Map<string, Frac>, ty: Map<string, Frac>): string[] {
  const moved: string[] = [];
  for (const inst of doc.instances) {
    const ntx = tx.get(inst.id);
    const nty = ty.get(inst.id);
    if ((ntx && !ntx.eq(inst.tx)) || (nty && !nty.eq(inst.ty))) moved.push(inst.id);
  }
  return moved;
}

function locateWitness(doc: AssemblyDoc, witness: string[], _axis: 'x' | 'y'): AssemblyIssue[] {
  const constraintIds = new Set<string>();
  for (const src of witness) {
    const sep = src.indexOf(':');
    const id = src.slice(sep + 1);
    if (id) constraintIds.add(id);
  }
  const parts = [...constraintIds].map((id) => {
    const c = doc.constraints.find((cc) => cc.id === id);
    return c ? `${id}: ${describeShort(doc, c)}` : id;
  });
  return [
    {
      scope: 'instance-conflict',
      subject: [...constraintIds].join(','),
      message: parts.length
        ? `实例之间的平移约束矛盾（精确定位到）：${parts.join('；')}`
        : '实例之间平移约束矛盾',
    },
  ];
}

function describeShort(doc: AssemblyDoc, c: AssemblyConstraint): string {
  const nm = (id: string) => findInstance(doc, id)?.name ?? id;
  const ref = (r: InterfaceRef) => `${nm(r.instance)}.${r.iface}`;
  switch (c.kind) {
    case 'pin':
      return `固定 ${nm(c.instance)}`;
    case 'sameX':
      return `${ref(c.a)} ≈ ${ref(c.b)} (X)`;
    case 'sameY':
      return `${ref(c.a)} ≈ ${ref(c.b)} (Y)`;
    case 'horiz':
      return `${ref(c.b)} = ${ref(c.a)} + ${c.delta.toDisplay()} (X)`;
    case 'vert':
      return `${ref(c.b)} = ${ref(c.a)} + ${c.delta.toDisplay()} (Y)`;
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/** Structural prerequisites: every instance resolves to a frozen summary. */
export function structuralIssues(doc: AssemblyDoc): AssemblyIssue[] {
  const issues = verifyProvenance(doc).filter(
    (i) => i.scope === 'missing-template' || i.scope === 'missing-interface' || i.scope === 'identity-change',
  );
  for (const inst of doc.instances) {
    const version = instanceVersion(doc, inst);
    if (!version) {
      if (!issues.some((i) => i.subject === inst.id)) {
        issues.push({
          scope: 'missing-template',
          subject: inst.id,
          message: `实例 ${inst.name} 引用的模板/版本不存在，无法冻结局部形状`,
        });
      }
      continue;
    }
    if (version.summary.interfaces.length === 0 && !issues.some((i) => i.subject === inst.id)) {
      issues.push({
        scope: 'missing-interface',
        subject: inst.id,
        message: `实例 ${inst.name} 的版本 ${version.id} 没有任何命名接口点`,
      });
    }
  }
  return issues;
}

export interface SolveAssemblyInput {
  doc: AssemblyDoc;
  method: SolveMethod;
}

/**
 * Solve the assembly without mutating the document. On any contradiction /
 * missing reference / unsolvable template it returns `ok:false` with located
 * issues; the caller must then update nothing (no half-updated instances).
 */
export function solveAssembly(input: SolveAssemblyInput): AssemblySolution {
  const { doc, method } = input;
  const structural = structuralIssues(doc);
  if (structural.length) {
    return {
      ok: false,
      method,
      tx: new Map(),
      ty: new Map(),
      variables: 0,
      equations: 0,
      internalEquationsRepeated: 0,
      distinctSummaries: 0,
      interfaceVariables: 0,
      moved: [],
      issues: structural,
    };
  }
  const result = method === 'interface' ? solveInterface(doc) : solveGlobal(doc);
  return result;
}

/** Apply translations atomically. Refuses the whole apply if any is missing. */
export function applyTranslation(
  doc: AssemblyDoc,
  tx: Map<string, Frac>,
  ty: Map<string, Frac>,
): { ok: boolean; doc: AssemblyDoc; missing: string[] } {
  const missing: string[] = [];
  for (const inst of doc.instances) {
    if (!tx.has(inst.id) || !ty.has(inst.id)) missing.push(inst.id);
  }
  if (missing.length) return { ok: false, doc, missing };
  const next: AssemblyDoc = {
    ...doc,
    instances: doc.instances.map((i) => ({ ...i, tx: tx.get(i.id) as Frac, ty: ty.get(i.id) as Frac })),
  };
  return { ok: true, doc: next, missing: [] };
}

/** World coordinates of every frozen point of an instance (its placed shape). */
export function instanceWorldPoints(
  doc: AssemblyDoc,
  inst: Pick<AssemblyInstance, 'id' | 'templateId' | 'versionId' | 'tx' | 'ty'>,
): Array<{ pointId: string; x: Frac; y: Frac }> {
  const version = instanceVersion(doc, inst);
  if (!version) return [];
  return Object.entries(version.summary.local).map(([pointId, p]) => ({
    pointId,
    x: p.x.add(inst.tx),
    y: p.y.add(inst.ty),
  }));
}
