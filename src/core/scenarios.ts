import { f } from './fraction';
import {
  Constraint,
  ConstraintDraft,
  SketchDoc,
  addConstraint,
  addPoint,
  addSegment,
  emptyDoc,
  nextConstraintId,
  nowIso,
} from './model';
import { solveDocument } from './solver';

/**
 * Demo documents used by the UI and the acceptance tests. They are ordinary
 * documents — nothing about the solver is special-cased for them.
 */

function docWithPoints(name: string, defs: Array<{ id: string; x: string; y: string }>): SketchDoc {
  const base = emptyDoc(name);
  const doc: SketchDoc = {
    ...base,
    points: defs.map((d) => ({ id: d.id, name: d.id, x: f(d.x), y: f(d.y) })),
  };
  return doc;
}

function pushConstraint(doc: SketchDoc, constraint: ConstraintDraft): SketchDoc {
  const id = nextConstraintId(doc);
  return {
    ...doc,
    constraints: [...doc.constraints, { ...constraint, id } as Constraint],
    nextConstraint: doc.nextConstraint + 1,
    updatedAt: nowIso(),
  };
}

function pushSegment(doc: SketchDoc, a: string, b: string): SketchDoc {
  const id = `S${doc.nextSegment}`;
  return {
    ...doc,
    segments: [...doc.segments, { id, a, b }],
    nextSegment: doc.nextSegment + 1,
  };
}

/**
 * The acceptance rectangle: A=(0,0) B=(4,0) C=(4,3) D=(0,3), A fixed, all
 * four sides axis-aligned and AB's horizontal difference pinned to 4.
 * Deliberately leaves the rectangle height free until the user locks it.
 */
export function buildRectangleDoc(): SketchDoc {
  let doc = docWithPoints('验收矩形', [
    { id: 'A', x: '0', y: '0' },
    { id: 'B', x: '4', y: '0' },
    { id: 'C', x: '4', y: '3' },
    { id: 'D', x: '0', y: '3' },
  ]);
  doc = pushSegment(doc, 'A', 'B');
  doc = pushSegment(doc, 'B', 'C');
  doc = pushSegment(doc, 'C', 'D');
  doc = pushSegment(doc, 'D', 'A');
  doc = pushConstraint(doc, { kind: 'fixed', point: 'A', x: f('0'), y: f('0') });
  doc = pushConstraint(doc, { kind: 'sameY', a: 'A', b: 'B' });
  doc = pushConstraint(doc, { kind: 'sameX', a: 'B', b: 'C' });
  doc = pushConstraint(doc, { kind: 'sameY', a: 'C', b: 'D' });
  doc = pushConstraint(doc, { kind: 'sameX', a: 'D', b: 'A' });
  doc = pushConstraint(doc, { kind: 'horiz', a: 'A', b: 'B', delta: f('4') });
  return doc;
}

export interface RectSpec {
  prefix: string;
  originX: string;
  originY: string;
  width: string;
  height: string;
}

/**
 * Two fully constrained independent rectangles: block decomposition splits
 * them into two unrelated components until an equalDiff constraint bridges
 * them.
 */
export function buildTwoRectangleDoc(): SketchDoc {
  let doc = docWithPoints('双矩形', []);
  const specs: RectSpec[] = [
    { prefix: 'R1', originX: '0', originY: '0', width: '4', height: '3' },
    { prefix: 'R2', originX: '10', originY: '0', width: '2', height: '5' },
  ];
  for (const spec of specs) {
    const ids = [`${spec.prefix}A`, `${spec.prefix}B`, `${spec.prefix}C`, `${spec.prefix}D`];
    const coords: Array<[string, string]> = [
      [spec.originX, spec.originY],
      [f(spec.originX).add(f(spec.width)).toCanonical(), spec.originY],
      [
        f(spec.originX).add(f(spec.width)).toCanonical(),
        f(spec.originY).add(f(spec.height)).toCanonical(),
      ],
      [spec.originX, f(spec.originY).add(f(spec.height)).toCanonical()],
    ];
    ids.forEach((id, i) => {
      doc = {
        ...doc,
        points: [...doc.points, { id, name: id, x: f(coords[i][0]), y: f(coords[i][1]) }],
      };
    });
    for (let i = 0; i < 4; i += 1) doc = pushSegment(doc, ids[i], ids[(i + 1) % 4]);
    doc = pushConstraint(doc, { kind: 'fixed', point: ids[0], x: f(spec.originX), y: f(spec.originY) });
    doc = pushConstraint(doc, { kind: 'sameY', a: ids[0], b: ids[1] });
    doc = pushConstraint(doc, { kind: 'sameX', a: ids[1], b: ids[2] });
    doc = pushConstraint(doc, { kind: 'sameY', a: ids[2], b: ids[3] });
    doc = pushConstraint(doc, { kind: 'sameX', a: ids[3], b: ids[0] });
    // Height is locked; width stays free so a drag can visibly stretch a part
    // and (after the bridge) propagate into the other part.
    doc = pushConstraint(doc, { kind: 'vert', a: ids[0], b: ids[3], delta: f(spec.height) });
  }
  return doc;
}

/** Adds the acceptance "AD vertical difference = 3" lock to the rectangle. */
export function withAdLock(doc: SketchDoc): SketchDoc {
  return pushConstraint(doc, { kind: 'vert', a: 'A', b: 'D', delta: f('3') });
}

/** Bridge the two rectangles: R1 width must equal R2 width. */
export function withEqualWidthBridge(doc: SketchDoc): SketchDoc {
  return pushConstraint(doc, {
    kind: 'equalDiff',
    axis: 'x',
    a: 'R1A',
    b: 'R1B',
    c: 'R2A',
    d: 'R2B',
  });
}

/** A free-form rectangle built by the demonstration "new rectangle" helper. */
export function buildFreeRectangle(originX: string, originY: string, width: string, height: string): SketchDoc {
  const w = f(width);
  const h = f(height);
  const ox = f(originX);
  const oy = f(originY);
  let doc = docWithPoints('新矩形', []);
  const ids = ['A', 'B', 'C', 'D'];
  const coords: Array<[string, string]> = [
    [ox.toCanonical(), oy.toCanonical()],
    [ox.add(w).toCanonical(), oy.toCanonical()],
    [ox.add(w).toCanonical(), oy.add(h).toCanonical()],
    [ox.toCanonical(), oy.add(h).toCanonical()],
  ];
  ids.forEach((id, i) => {
    doc = { ...doc, points: [...doc.points, { id, name: id, x: f(coords[i][0]), y: f(coords[i][1]) }] };
  });
  for (let i = 0; i < 4; i += 1) doc = pushSegment(doc, ids[i], ids[(i + 1) % 4]);
  doc = pushConstraint(doc, { kind: 'sameY', a: 'A', b: 'B' });
  doc = pushConstraint(doc, { kind: 'sameX', a: 'B', b: 'C' });
  doc = pushConstraint(doc, { kind: 'sameY', a: 'C', b: 'D' });
  doc = pushConstraint(doc, { kind: 'sameX', a: 'D', b: 'A' });
  doc = pushConstraint(doc, { kind: 'horiz', a: 'A', b: 'B', delta: w });
  doc = pushConstraint(doc, { kind: 'vert', a: 'A', b: 'D', delta: h });
  return doc;
}

export function settle(doc: SketchDoc): SketchDoc {
  return solveDocument(doc).doc;
}

export { addPoint, addSegment, addConstraint };
