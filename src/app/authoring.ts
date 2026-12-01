import { Frac, f } from '../core/fraction';
import {
  ConstraintDraft,
  SketchDoc,
  addSegment,
  cloneDoc,
  constraintPoints,
  nextConstraintId,
  nextPointId,
  nextSegmentId,
  nowIso,
  pointName,
} from '../core/model';
import { solveDocument, validateDocument, WitnessDetail } from '../core/solver';

/**
 * Geometry authoring helpers shared by the editor shell and the tests:
 * placing points, drawing segments, and building a rectangle from two clicks.
 */

export interface PlacePointResult {
  doc: SketchDoc;
  pointId: string;
}

export function placePoint(doc: SketchDoc, x: Frac, y: Frac): PlacePointResult {
  const next = cloneDoc(doc);
  const pointId = nextPointId(next);
  next.points.push({ id: pointId, name: pointId, x, y });
  next.nextPoint += 1;
  next.updatedAt = nowIso();
  return { doc: next, pointId };
}

export interface ConstrainOutcome {
  ok: boolean;
  doc: SketchDoc;
  constraintId: string | null;
  errors: string[];
  witness: WitnessDetail | null;
}

/** Adds a constraint, then rejects the whole edit if it makes the system clash. */
export function tryAddConstraint(doc: SketchDoc, draft: ConstraintDraft): ConstrainOutcome {
  const candidate = cloneDoc(doc);
  const id = nextConstraintId(candidate);
  candidate.constraints.push({ ...draft, id } as ConstraintDraft & { id: string });
  candidate.nextConstraint += 1;
  const check = validateDocument(candidate);
  if (!check.ok) {
    return {
      ok: false,
      doc,
      constraintId: null,
      errors: ['新约束与现有硬约束矛盾，整次编辑已撤销（没有删除任何尺寸）'],
      witness: check.witness,
    };
  }
  const solved = solveDocument(candidate);
  if (solved.status === 'inconsistent') {
    return { ok: false, doc, constraintId: null, errors: ['新约束导致系统无解，整次编辑已撤销'], witness: solved.witness };
  }
  return { ok: true, doc: solved.doc, constraintId: id, errors: [], witness: null };
}

/** Removes a point with its referencing constraints/segments (already confirmed). */
export function removePoint(doc: SketchDoc, pointId: string): SketchDoc {
  const next = cloneDoc(doc);
  next.points = next.points.filter((p) => p.id !== pointId);
  next.segments = next.segments.filter((s) => s.a !== pointId && s.b !== pointId);
  next.constraints = next.constraints.filter((c) => !constraintPoints(c).includes(pointId));
  next.updatedAt = nowIso();
  return next;
}

export function removeConstraintById(doc: SketchDoc, constraintId: string): SketchDoc {
  const next = cloneDoc(doc);
  next.constraints = next.constraints.filter((c) => c.id !== constraintId);
  next.updatedAt = nowIso();
  return next;
}

export function removeSegmentById(doc: SketchDoc, segmentId: string): SketchDoc {
  const next = cloneDoc(doc);
  next.segments = next.segments.filter((s) => s.id !== segmentId);
  next.updatedAt = nowIso();
  return next;
}

export interface SegmentOutcome {
  ok: boolean;
  doc: SketchDoc;
  segmentId: string | null;
  error: string;
}

export function connectPoints(doc: SketchDoc, a: string, b: string): SegmentOutcome {
  try {
    const { doc: next, segment } = addSegment(doc, a, b);
    const check = validateDocument(next);
    if (!check.ok) {
      return { ok: false, doc, segmentId: null, error: '新增线段后几何无解' };
    }
    return { ok: true, doc: solveDocument(next).doc, segmentId: segment.id, error: '' };
  } catch (err) {
    return { ok: false, doc, segmentId: null, error: (err as Error).message };
  }
}

export function renameSegmentId(doc: SketchDoc, segmentId: string): string {
  const next = nextSegmentId(doc);
  void segmentId;
  return next;
}

export function pointSummary(doc: SketchDoc, id: string): string {
  const point = doc.points.find((p) => p.id === id);
  return point ? pointName(doc, point.id) : id;
}

/** Suggests an exact value for a new horizontal/vertical dimension. */
export function suggestDelta(doc: SketchDoc, a: string, b: string, axis: 'x' | 'y'): string {
  const pa = doc.points.find((p) => p.id === a);
  const pb = doc.points.find((p) => p.id === b);
  if (!pa || !pb) return '0';
  const va = axis === 'x' ? pa.x : pa.y;
  const vb = axis === 'x' ? pb.x : pb.y;
  return vb.sub(va).toCanonical();
}

export function parseValue(text: string): Frac {
  return f(text);
}
