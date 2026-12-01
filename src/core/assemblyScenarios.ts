import { Frac, f } from './fraction';
import { addConstraint, addSegment, emptyDoc } from './model';
import {
  AssemblyDoc,
  AssemblyInstance,
  AssemblyConstraint,
  PartTemplate,
  TemplateVersion,
  cloneTemplate,
  newAssemblyDoc,
  publishVersion,
  touchAssembly,
} from './assembly';

/**
 * Demo assemblies. They are ordinary documents — nothing about the solvers is
 * special-cased for them. The two-plate example is the acceptance scenario
 * from the task: width 4 ⇒ B origin 6; publish width 5 ⇒ adopt ⇒ B origin 7,
 * while the earlier release snapshot stays at 6.
 */

const RECT_CORNERS = ['A', 'B', 'C', 'D'] as const;

export interface RectTemplateSpec {
  id: string;
  name: string;
  width: string;
  height: string;
}

/**
 * A fully constrained rectangular plate:
 * A=(0,0) fixed, A-B bottom edge horizontal width, A-D left edge vertical
 * height, axis aligned. Width/height are parameterisable dimensions.
 * Interfaces: 原点=A, 左接口=D (top-left), 右接口=B (bottom-right).
 */
export function buildRectTemplate(spec: RectTemplateSpec): PartTemplate {
  const w = f(spec.width);
  const h = f(spec.height);
  let doc = emptyDoc(spec.name);
  const coords: Array<[string, Frac, Frac]> = [
    ['A', f('0'), f('0')],
    ['B', w, f('0')],
    ['C', w, h],
    ['D', f('0'), h],
  ];
  doc = { ...doc, points: coords.map(([id, x, y]) => ({ id, name: id, x, y })) };
  for (let i = 0; i < 4; i += 1) doc = addSegment(doc, RECT_CORNERS[i], RECT_CORNERS[(i + 1) % 4]).doc;
  doc = addConstraint(doc, { kind: 'fixed', point: 'A', x: f('0'), y: f('0') }).doc;
  doc = addConstraint(doc, { kind: 'sameY', a: 'A', b: 'B' }).doc;
  doc = addConstraint(doc, { kind: 'sameX', a: 'B', b: 'C' }).doc;
  doc = addConstraint(doc, { kind: 'sameY', a: 'C', b: 'D' }).doc;
  doc = addConstraint(doc, { kind: 'sameX', a: 'D', b: 'A' }).doc;
  // Width + height are parameterisable, axis aligned and fully determined.
  const widthAdd = addConstraint(doc, { kind: 'horiz', a: 'A', b: 'B', delta: w });
  doc = widthAdd.doc;
  const heightAdd = addConstraint(doc, { kind: 'vert', a: 'A', b: 'D', delta: h });
  doc = heightAdd.doc;

  return {
    id: spec.id,
    name: spec.name,
    baseDoc: doc,
    params: [
      { name: '宽度', constraintId: widthAdd.constraint.id },
      { name: '高度', constraintId: heightAdd.constraint.id },
    ],
    interfaces: [
      { name: '原点', pointId: 'A' },
      { name: '右接口', pointId: 'B' },
      { name: '左接口', pointId: 'D' },
    ],
    versions: [],
    nextVersion: 1,
  };
}

/**
 * Two identical plates. A is pinned at the origin. Constraint: B's left
 * interface is 2 to the right of A's right interface (directed horizontal).
 *
 * With width 4: A right = 4, B left must be 6, so B origin (local 0) = 6.
 */
export function buildTwoPlateAssembly(width = '4'): AssemblyDoc {
  const tpl = buildRectTemplate({ id: 'TPL', name: '板件', width, height: '3' });
  const pub = publishVersion(tpl, { 宽度: f(width), 高度: f('3') });
  const template = pub.template;
  const version = pub.version as TemplateVersion;

  let doc = newAssemblyDoc('双板装配');
  doc = { ...doc, templates: [template], instances: [] };
  const a: AssemblyInstance = {
    id: 'I1',
    name: 'A',
    templateId: template.id,
    versionId: version.id,
    params: { 宽度: width, 高度: '3' },
    tx: f('0'),
    ty: f('0'),
  };
  const b: AssemblyInstance = {
    id: 'I2',
    name: 'B',
    templateId: template.id,
    versionId: version.id,
    params: { 宽度: width, 高度: '3' },
    tx: f('6'),
    ty: f('0'),
  };
  const pin: AssemblyConstraint = { kind: 'pin', id: 'A1', instance: 'I1', tx: f('0'), ty: f('0') };
  const gap: AssemblyConstraint = {
    kind: 'horiz',
    id: 'A2',
    a: { instance: 'I1', iface: '右接口' },
    b: { instance: 'I2', iface: '左接口' },
    delta: f('2'),
  };
  doc = {
    ...doc,
    instances: [a, b],
    constraints: [pin, gap],
    nextInstance: 3,
    nextConstraint: 3,
  };
  doc = touchAssembly(doc);
  // Record the first release snapshot at the width-4 state.
  doc = freezeRelease(doc, 'WB-4 发布稿', 'global');
  return doc;
}

/**
 * Cabinet demo: ten identical parts (the plate, width 4) laid out in a row with
 * a uniform interface gap, plus ONE differently parameterised part (width 2.5,
 * a divider). Each consecutive pair is constrained left-of-right with the same
 * gap. A pin fixes the first part.
 *
 * Layout: parts are chained so origins land at 0, 6, 12, ... The 11th
 * (different param) part follows the tenth with the same gap rule.
 */
export interface CabinetLayout {
  sameGap: string;
  identicalCount: number;
  dividerWidth: string;
  dividerGap: string;
}

export function buildCabinetAssembly(layout: CabinetLayout = { sameGap: '2', identicalCount: 10, dividerWidth: '2.5', dividerGap: '1.5' }): {
  doc: AssemblyDoc;
  templateId: string;
  identicalVersionId: string;
  dividerVersionId: string;
} {
  const tpl = buildRectTemplate({ id: 'TPL-CAB', name: '侧板', width: '4', height: '3' });
  const pub4 = publishVersion(tpl, { 宽度: f('4'), 高度: f('3') });
  const pubDivider = publishVersion(pub4.template, { 宽度: f(layout.dividerWidth), 高度: f('3') });
  if (!pub4.version || !pubDivider.version) throw new Error('柜架示例模板发布失败');
  const template = pubDivider.template;
  const v4 = pub4.version.id;
  const vDiv = pubDivider.version.id;

  let doc = newAssemblyDoc('柜架装配（10 件 + 1 件）');
  doc = { ...doc, templates: [template], instances: [], constraints: [] };

  const gap = f(layout.sameGap);
  const instances: AssemblyInstance[] = [];
  const constraints: AssemblyConstraint[] = [];
  // The identical parts occupy 0..N-1; width 4 ⇒ each follows at +6.
  const step = f('4').add(gap);
  for (let k = 0; k < layout.identicalCount; k += 1) {
    instances.push({
      id: `I${k + 1}`,
      name: `侧板${k + 1}`,
      templateId: template.id,
      versionId: v4,
      params: { 宽度: '4', 高度: '3' },
      tx: step.mul(f(k)),
      ty: f('0'),
    });
  }
  // The differing-parameter part follows the last identical part.
  const dividerIndex = layout.identicalCount;
  const dividerX = f('4').add(gap).mul(f(layout.identicalCount));
  instances.push({
    id: `I${dividerIndex + 1}`,
    name: '分隔板',
    templateId: template.id,
    versionId: vDiv,
    params: { 宽度: layout.dividerWidth, 高度: '3' },
    tx: dividerX,
    ty: f('0'),
  });

  constraints.push({ kind: 'pin', id: 'C1', instance: 'I1', tx: f('0'), ty: f('0') });
  let cid = 2;
  for (let k = 0; k < instances.length - 1; k += 1) {
    const isDividerEdge = k === instances.length - 2; // last pair includes the divider
    constraints.push({
      kind: 'horiz',
      id: `C${cid}`,
      a: { instance: instances[k].id, iface: '右接口' },
      b: { instance: instances[k + 1].id, iface: '左接口' },
      delta: isDividerEdge ? f(layout.dividerGap) : gap,
    });
    cid += 1;
  }

  doc = {
    ...doc,
    instances,
    constraints,
    nextInstance: instances.length + 1,
    nextConstraint: cid,
  };
  doc = touchAssembly(doc);
  return { doc, templateId: template.id, identicalVersionId: v4, dividerVersionId: vDiv };
}

/**
 * Freeze a release snapshot from the current committed doc. The snapshot keeps
 * each instance's frozen local shape at this moment, so a later adoption can
 * never rewrite it.
 */
export function freezeRelease(doc: AssemblyDoc, label: string, method: 'global' | 'interface'): AssemblyDoc {
  const release = {
    id: `REL-${doc.releases.length + 1}`,
    label,
    at: new Date().toISOString(),
    method,
    instances: doc.instances.map((inst) => {
      const template = doc.templates.find((t) => t.id === inst.templateId);
      const version = template?.versions.find((v) => v.id === inst.versionId);
      const summary = version?.summary;
      return {
        id: inst.id,
        name: inst.name,
        templateId: inst.templateId,
        templateName: template?.name ?? inst.templateId,
        versionId: inst.versionId,
        version: version?.version ?? 0,
        params: { ...inst.params },
        tx: inst.tx,
        ty: inst.ty,
        local: summary
          ? Object.fromEntries(Object.entries(summary.local).map(([k, v]) => [k, { x: v.x, y: v.y }]))
          : {},
        interfaces: summary
          ? summary.interfaces.map((i) => ({ name: i.name, pointId: i.pointId, identity: i.identity, x: i.x, y: i.y }))
          : [],
      };
    }),
    constraints: doc.constraints.map((c) => ({ ...c })),
  };
  return { ...doc, releases: [...doc.releases, release] };
}

/** The width-5 template revision used by the acceptance scenario. */
export function reviseWidth(template: PartTemplate, width: string): PartTemplate {
  const next = cloneTemplate(template);
  const widthCon = next.params.find((p) => p.name === '宽度');
  if (!widthCon) return next;
  const idx = next.baseDoc.constraints.findIndex((c) => c.id === widthCon.constraintId);
  if (idx < 0) return next;
  const c = next.baseDoc.constraints[idx];
  if (c.kind === 'horiz' || c.kind === 'vert') next.baseDoc.constraints[idx] = { ...c, delta: f(width) };
  return next;
}
