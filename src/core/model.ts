import { Frac, f } from './fraction';

export type Axis = 'x' | 'y';

export interface PointRec {
  id: string;
  name: string;
  x: Frac;
  y: Frac;
}

export interface SegmentRec {
  id: string;
  a: string;
  b: string;
}

export interface FixedConstraint {
  kind: 'fixed';
  id: string;
  point: string;
  x: Frac;
  y: Frac;
}

export interface SameXConstraint {
  kind: 'sameX';
  id: string;
  a: string;
  b: string;
}

export interface SameYConstraint {
  kind: 'sameY';
  id: string;
  a: string;
  b: string;
}

/** Directed horizontal coordinate difference: x_b - x_a = delta. */
export interface HorizConstraint {
  kind: 'horiz';
  id: string;
  a: string;
  b: string;
  delta: Frac;
}

/** Directed vertical coordinate difference: y_b - y_a = delta. */
export interface VertConstraint {
  kind: 'vert';
  id: string;
  a: string;
  b: string;
  delta: Frac;
}

/** Two directed coordinate differences are equal: b-a = d-c on one axis. */
export interface EqualDiffConstraint {
  kind: 'equalDiff';
  id: string;
  axis: Axis;
  a: string;
  b: string;
  c: string;
  d: string;
}

export type Constraint =
  | FixedConstraint
  | SameXConstraint
  | SameYConstraint
  | HorizConstraint
  | VertConstraint
  | EqualDiffConstraint;

/** A constraint before the document assigns it an id. */
export type ConstraintDraft =
  | Omit<FixedConstraint, 'id'>
  | Omit<SameXConstraint, 'id'>
  | Omit<SameYConstraint, 'id'>
  | Omit<HorizConstraint, 'id'>
  | Omit<VertConstraint, 'id'>
  | Omit<EqualDiffConstraint, 'id'>;

export interface SketchDoc {
  id: string;
  name: string;
  points: PointRec[];
  segments: SegmentRec[];
  constraints: Constraint[];
  nextPoint: number;
  nextSegment: number;
  nextConstraint: number;
  createdAt: string;
  updatedAt: string;
}

export const DOC_VERSION = 1;

export function nowIso(): string {
  return new Date().toISOString();
}

export function emptyDoc(name = '未命名草图'): SketchDoc {
  const stamp = nowIso();
  return {
    id: `doc-${stamp}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    points: [],
    segments: [],
    constraints: [],
    nextPoint: 1,
    nextSegment: 1,
    nextConstraint: 1,
    createdAt: stamp,
    updatedAt: stamp,
  };
}

export function findPoint(doc: SketchDoc, id: string): PointRec | undefined {
  return doc.points.find((p) => p.id === id);
}

export function pointName(doc: SketchDoc, id: string): string {
  const p = findPoint(doc, id);
  return p ? p.name || p.id : `缺失(${id})`;
}

export function cloneDoc(doc: SketchDoc): SketchDoc {
  return {
    ...doc,
    points: doc.points.map((p) => ({ ...p })),
    segments: doc.segments.map((s) => ({ ...s })),
    constraints: doc.constraints.map((c) => ({ ...c })),
  };
}

export function nextPointId(doc: SketchDoc): string {
  return `P${doc.nextPoint}`;
}

export function nextSegmentId(doc: SketchDoc): string {
  return `S${doc.nextSegment}`;
}

export function nextConstraintId(doc: SketchDoc): string {
  return `C${doc.nextConstraint}`;
}

export function addPoint(doc: SketchDoc, x: Frac, y: Frac, name?: string): { doc: SketchDoc; point: PointRec } {
  const next = cloneDoc(doc);
  const id = nextPointId(next);
  const point: PointRec = { id, name: name ?? id, x, y };
  next.points.push(point);
  next.nextPoint += 1;
  next.updatedAt = nowIso();
  return { doc: next, point };
}

export function addSegment(doc: SketchDoc, a: string, b: string): { doc: SketchDoc; segment: SegmentRec } {
  if (a === b) throw new Error('线段的两个端点不能是同一个点');
  if (!findPoint(doc, a) || !findPoint(doc, b)) throw new Error('线段引用了不存在的点');
  if (doc.segments.some((s) => (s.a === a && s.b === b) || (s.a === b && s.b === a))) {
    throw new Error('这两个点之间已经存在线段');
  }
  const next = cloneDoc(doc);
  const segment: SegmentRec = { id: nextSegmentId(next), a, b };
  next.segments.push(segment);
  next.nextSegment += 1;
  next.updatedAt = nowIso();
  return { doc: next, segment };
}

export function addConstraint(doc: SketchDoc, constraint: ConstraintDraft): { doc: SketchDoc; constraint: Constraint } {
  for (const c of doc.constraints) {
    if (sameConstraint(c, constraint as Constraint)) throw new Error('完全相同且同向的约束已存在');
  }
  const next = cloneDoc(doc);
  const withId: Constraint = { ...constraint, id: nextConstraintId(next) } as Constraint;
  next.constraints.push(withId);
  next.nextConstraint += 1;
  next.updatedAt = nowIso();
  return { doc: next, constraint: withId };
}

export function sameConstraint(a: Constraint | ConstraintDraft, b: Constraint | ConstraintDraft): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'fixed':
      return a.point === (b as FixedConstraint).point && a.x.eq((b as FixedConstraint).x) && a.y.eq((b as FixedConstraint).y);
    case 'sameX':
    case 'sameY': {
      const other = b as SameXConstraint | SameYConstraint;
      return (a.a === other.a && a.b === other.b) || (a.a === other.b && a.b === other.a);
    }
    case 'horiz':
    case 'vert': {
      const other = b as HorizConstraint | VertConstraint;
      return a.a === other.a && a.b === other.b && a.delta.eq(other.delta) && other.kind === a.kind;
    }
    case 'equalDiff': {
      const other = b as EqualDiffConstraint;
      if (a.axis !== other.axis) return false;
      return (
        (a.a === other.a && a.b === other.b && a.c === other.c && a.d === other.d) ||
        (a.a === other.c && a.b === other.d && a.c === other.a && a.d === other.b)
      );
    }
    default:
      return false;
  }
}

export function constraintPoints(c: Constraint): string[] {
  switch (c.kind) {
    case 'fixed':
      return [c.point];
    case 'sameX':
    case 'sameY':
    case 'horiz':
    case 'vert':
      return [c.a, c.b];
    case 'equalDiff':
      return [c.a, c.b, c.c, c.d];
    default:
      return [];
  }
}

export function constraintIsDimension(c: Constraint): boolean {
  return c.kind === 'horiz' || c.kind === 'vert' || c.kind === 'fixed';
}

export function describeConstraint(doc: SketchDoc, c: Constraint): string {
  const n = (id: string) => pointName(doc, id);
  switch (c.kind) {
    case 'fixed':
      return `固定 ${n(c.point)} = (${c.x.toDisplay()}, ${c.y.toDisplay()})`;
    case 'sameX':
      return `${n(c.a)} 与 ${n(c.b)} 同 X`;
    case 'sameY':
      return `${n(c.a)} 与 ${n(c.b)} 同 Y`;
    case 'horiz':
      return `${n(c.a)}→${n(c.b)} 水平差 ${c.delta.toDisplay()}`;
    case 'vert':
      return `${n(c.a)}→${n(c.b)} 竖直差 ${c.delta.toDisplay()}`;
    case 'equalDiff':
      return `${n(c.a)}→${n(c.b)} 的 ${c.axis === 'x' ? 'X' : 'Y'} 差 = ${n(c.c)}→${n(c.d)} 的 ${c.axis === 'x' ? 'X' : 'Y'} 差`;
    default:
      return '未知约束';
  }
}

export function dimensionValue(doc: SketchDoc, c: Constraint): Frac | null {
  if (c.kind === 'horiz' || c.kind === 'vert') return c.delta;
  if (c.kind === 'fixed') {
    const p = findPoint(doc, c.point);
    return p ? c.x.sub(p.x).abs().add(c.y.sub(p.y).abs()) : null;
  }
  return null;
}

/** Constraints and segments that would disappear if a point is deleted. */
export function deletionPreview(doc: SketchDoc, pointId: string): {
  point: PointRec | undefined;
  segments: SegmentRec[];
  constraints: Constraint[];
} {
  return {
    point: findPoint(doc, pointId),
    segments: doc.segments.filter((s) => s.a === pointId || s.b === pointId),
    constraints: doc.constraints.filter((c) => constraintPoints(c).includes(pointId)),
  };
}

export function deletePointCascade(doc: SketchDoc, pointId: string): SketchDoc {
  const next = cloneDoc(doc);
  const preview = deletionPreview(next, pointId);
  next.points = next.points.filter((p) => p.id !== pointId);
  next.segments = next.segments.filter((s) => s.a !== pointId && s.b !== pointId);
  const removed = new Set(preview.constraints.map((c) => c.id));
  next.constraints = next.constraints.filter((c) => !removed.has(c.id));
  next.updatedAt = nowIso();
  return next;
}

export function removeConstraint(doc: SketchDoc, constraintId: string): SketchDoc {
  const next = cloneDoc(doc);
  next.constraints = next.constraints.filter((c) => c.id !== constraintId);
  next.updatedAt = nowIso();
  return next;
}

export function removeSegment(doc: SketchDoc, segmentId: string): SketchDoc {
  const next = cloneDoc(doc);
  next.segments = next.segments.filter((s) => s.id !== segmentId);
  next.updatedAt = nowIso();
  return next;
}

export function updateConstraintValue(doc: SketchDoc, constraintId: string, patch: { delta?: Frac; x?: Frac; y?: Frac }): SketchDoc {
  const next = cloneDoc(doc);
  next.constraints = next.constraints.map((c) => {
    if (c.id !== constraintId) return c;
    if (c.kind === 'horiz' || c.kind === 'vert') {
      if (!patch.delta) throw new Error('缺少尺寸值');
      return { ...c, delta: patch.delta };
    }
    if (c.kind === 'fixed') {
      return { ...c, x: patch.x ?? c.x, y: patch.y ?? c.y };
    }
    throw new Error('该约束没有可编辑的尺寸值');
  });
  next.updatedAt = nowIso();
  return next;
}

/** Validate structural references so a corrupted import cannot crash the solver. */
export function validateDoc(doc: SketchDoc): string[] {
  const errors: string[] = [];
  if (!doc || !Array.isArray(doc.points) || !Array.isArray(doc.segments) || !Array.isArray(doc.constraints)) {
    errors.push('文档结构不完整');
    return errors;
  }
  const ids = new Set<string>();
  for (const p of doc.points) {
    if (ids.has(p.id)) errors.push(`点编号重复: ${p.id}`);
    ids.add(p.id);
    if (!(p.x instanceof Frac) || !(p.y instanceof Frac)) errors.push(`点 ${p.id} 坐标不是有理数`);
  }
  for (const s of doc.segments) {
    if (!ids.has(s.a) || !ids.has(s.b)) errors.push(`线段 ${s.id} 引用了不存在的点`);
  }
  for (const c of doc.constraints) {
    for (const ref of constraintPoints(c)) {
      if (!ids.has(ref)) errors.push(`约束 ${c.id} 引用了不存在的点 ${ref}`);
    }
    if (c.kind === 'horiz' || c.kind === 'vert') {
      if (!(c.delta instanceof Frac)) errors.push(`约束 ${c.id} 的尺寸不是有理数`);
    }
  }
  return errors;
}

export function touch(doc: SketchDoc): SketchDoc {
  return { ...doc, updatedAt: nowIso() };
}

export function fracFromInput(text: string, fallback?: Frac): Frac {
  try {
    return f(text);
  } catch (err) {
    if (fallback) return fallback;
    throw err;
  }
}
