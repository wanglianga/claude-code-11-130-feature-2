import { Frac, f } from './fraction';
import {
  Constraint,
  PointRec,
  SegmentRec,
  SketchDoc,
  constraintPoints,
  emptyDoc,
  nowIso,
  validateDoc,
} from './model';

/**
 * JSON (de)serialisation of a project. Rationals are persisted as canonical
 * strings, so reopening a project can never drift through floating point.
 */

export const PROJECT_FORMAT = 'parametric-sketch-project';
export const PROJECT_VERSION = 1;

interface SerializedPoint {
  id: string;
  name: string;
  x: string;
  y: string;
}

interface SerializedSegment {
  id: string;
  a: string;
  b: string;
}

type SerializedConstraint = Record<string, unknown> & { kind: string; id: string };

export interface SerializedProject {
  format: string;
  version: number;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  nextPoint: number;
  nextSegment: number;
  nextConstraint: number;
  points: SerializedPoint[];
  segments: SerializedSegment[];
  constraints: SerializedConstraint[];
  meta?: {
    savedAt?: string;
    note?: string;
  };
}

function serializeConstraint(c: Constraint): SerializedConstraint {
  const base = { kind: c.kind, id: c.id };
  switch (c.kind) {
    case 'fixed':
      return { ...base, point: c.point, x: c.x.toCanonical(), y: c.y.toCanonical() };
    case 'sameX':
    case 'sameY':
      return { ...base, a: c.a, b: c.b };
    case 'horiz':
    case 'vert':
      return { ...base, a: c.a, b: c.b, delta: c.delta.toCanonical() };
    case 'equalDiff':
      return { ...base, axis: c.axis, a: c.a, b: c.b, c: c.c, d: c.d };
    default:
      return base;
  }
}

export function serializeDoc(doc: SketchDoc, note?: string): SerializedProject {
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    id: doc.id,
    name: doc.name,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    nextPoint: doc.nextPoint,
    nextSegment: doc.nextSegment,
    nextConstraint: doc.nextConstraint,
    points: doc.points.map((p) => ({
      id: p.id,
      name: p.name,
      x: p.x.toCanonical(),
      y: p.y.toCanonical(),
    })),
    segments: doc.segments.map((s) => ({ id: s.id, a: s.a, b: s.b })),
    constraints: doc.constraints.map(serializeConstraint),
    meta: { savedAt: nowIso(), note },
  };
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`工程文件字段 ${field} 缺失`);
  return value;
}

function frac(value: unknown, field: string): Frac {
  if (typeof value !== 'string') throw new Error(`工程文件字段 ${field} 必须是有理数字符串`);
  try {
    return f(value);
  } catch {
    throw new Error(`工程文件字段 ${field} 不是合法有理数: ${String(value)}`);
  }
}

function deserializeConstraint(raw: SerializedConstraint): Constraint {
  const id = str(raw.id, 'constraint.id');
  const kind = str(raw.kind, 'constraint.kind');
  switch (kind) {
    case 'fixed':
      return { kind, id, point: str(raw.point, 'fixed.point'), x: frac(raw.x, 'fixed.x'), y: frac(raw.y, 'fixed.y') };
    case 'sameX':
    case 'sameY':
      return { kind, id, a: str(raw.a, `${kind}.a`), b: str(raw.b, `${kind}.b`) };
    case 'horiz':
    case 'vert':
      return {
        kind,
        id,
        a: str(raw.a, `${kind}.a`),
        b: str(raw.b, `${kind}.b`),
        delta: frac(raw.delta, `${kind}.delta`),
      };
    case 'equalDiff': {
      const axis = str(raw.axis, 'equalDiff.axis');
      if (axis !== 'x' && axis !== 'y') throw new Error('equalDiff.axis 必须是 x 或 y');
      return {
        kind,
        id,
        axis,
        a: str(raw.a, 'equalDiff.a'),
        b: str(raw.b, 'equalDiff.b'),
        c: str(raw.c, 'equalDiff.c'),
        d: str(raw.d, 'equalDiff.d'),
      };
    }
    default:
      throw new Error(`未知约束类型: ${kind}`);
  }
}

export function deserializeDoc(raw: unknown): SketchDoc {
  if (!raw || typeof raw !== 'object') throw new Error('工程文件不是对象');
  const project = raw as SerializedProject;
  if (project.format !== PROJECT_FORMAT) throw new Error('不是本应用的工程文件');
  if (typeof project.version !== 'number' || project.version > PROJECT_VERSION) {
    throw new Error(`工程版本 ${project.version} 高于本程序支持的 ${PROJECT_VERSION}`);
  }
  if (!Array.isArray(project.points) || !Array.isArray(project.segments) || !Array.isArray(project.constraints)) {
    throw new Error('工程文件缺少点/线段/约束数组');
  }
  const points: PointRec[] = project.points.map((p) => ({
    id: str(p.id, 'point.id'),
    name: typeof p.name === 'string' && p.name ? p.name : p.id,
    x: frac(p.x, `point.${p.id}.x`),
    y: frac(p.y, `point.${p.id}.y`),
  }));
  const segments: SegmentRec[] = project.segments.map((s) => ({
    id: str(s.id, 'segment.id'),
    a: str(s.a, 'segment.a'),
    b: str(s.b, 'segment.b'),
  }));
  const constraints = project.constraints.map((c) => deserializeConstraint(c));
  const maxPoint = points.reduce((acc, p) => {
    const m = /^P(\d+)$/.exec(p.id);
    return m ? Math.max(acc, Number(m[1])) : acc;
  }, 0);
  const maxSegment = segments.reduce((acc, s) => {
    const m = /^S(\d+)$/.exec(s.id);
    return m ? Math.max(acc, Number(m[1])) : acc;
  }, 0);
  const maxConstraint = constraints.reduce((acc, c) => {
    const m = /^C(\d+)$/.exec(c.id);
    return m ? Math.max(acc, Number(m[1])) : acc;
  }, 0);
  const doc: SketchDoc = {
    id: str(project.id, 'id'),
    name: str(project.name, 'name'),
    createdAt: str(project.createdAt, 'createdAt'),
    updatedAt: str(project.updatedAt, 'updatedAt'),
    points,
    segments,
    constraints,
    nextPoint: Math.max(typeof project.nextPoint === 'number' ? project.nextPoint : 1, maxPoint + 1),
    nextSegment: Math.max(typeof project.nextSegment === 'number' ? project.nextSegment : 1, maxSegment + 1),
    nextConstraint: Math.max(
      typeof project.nextConstraint === 'number' ? project.nextConstraint : 1,
      maxConstraint + 1,
    ),
  };
  const errors = validateDoc(doc);
  if (errors.length) throw new Error(`工程文件引用校验失败: ${errors.join('; ')}`);
  return doc;
}

/** Structural fingerprint used to detect a stale async solve. */
export function docFingerprint(doc: SketchDoc): string {
  const parts: string[] = [doc.updatedAt, doc.points.length.toString(), doc.constraints.length.toString()];
  for (const c of doc.constraints) parts.push(`${c.id}:${c.kind}`);
  return parts.join('|');
}

export function emptyProject(seed?: { name?: string; pointsX?: Array<[string, string]> }): SketchDoc {
  const doc = emptyDoc(seed?.name ?? '草稿工程');
  if (!seed?.pointsX) return doc;
  return {
    ...doc,
    points: seed.pointsX.map(([id, x]) => ({
      id,
      name: id,
      x: f(x),
      y: f('0'),
    })),
  };
}

export function ensureUniqueName(existing: string[], candidate: string): string {
  let name = candidate;
  let i = 2;
  while (existing.includes(name)) {
    name = `${candidate} (${i})`;
    i += 1;
  }
  return name;
}

export function constraintFromParts(parts: Record<string, unknown>): Constraint {
  return deserializeConstraint(parts as unknown as SerializedConstraint);
}

export function docReferences(doc: SketchDoc): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const p of doc.points) map.set(p.id, []);
  for (const c of doc.constraints) {
    for (const ref of constraintPoints(c)) {
      const list = map.get(ref);
      if (list) list.push(c.id);
      else map.set(ref, [c.id]);
    }
  }
  for (const s of doc.segments) {
    for (const ref of [s.a, s.b]) {
      const list = map.get(ref);
      if (list) list.push(s.id);
      else map.set(ref, [s.id]);
    }
  }
  return map;
}

/** Convenience for UI code that starts from a JS number. */
export function num(value: number): string {
  return Frac.fromNumber(value).toCanonical();
}
