import { Frac, ZERO } from './fraction';
import { SketchDoc, cloneDoc, findPoint, nowIso } from './model';
import { solveDocument, validateDocument } from './solver';
import { compileSystem } from './constraints';

/**
 * Part templates and the assembly that instantiates them.
 *
 * A part template is one independent sketch document plus *named parameter
 * dimensions* and *named interface points*. Publishing a version freezes the
 * solved local shape (parameters fixed), so every instance can only translate
 * that frozen shape — never rotate, scale, or re-solve its internals.
 *
 * The word "frozen" is load-bearing: the assembly solver downstream only ever
 * sees the local coordinates captured here. Assembly constraints therefore
 * cannot push back into a template's shape.
 */

export interface TemplateParamDecl {
  /** e.g. 宽度 */
  name: string;
  /** The horiz/vert dimension constraint whose value this parameter drives. */
  constraintId: string;
}

export interface InterfaceDecl {
  /** e.g. 原点 / 左接口 / 右接口 */
  name: string;
  /** The point (in the template's base document) this interface names. */
  pointId: string;
}

export interface PartTemplate {
  id: string;
  name: string;
  /** "父任务的一份独立草图及参数尺寸" — a normal sketch document. */
  baseDoc: SketchDoc;
  params: TemplateParamDecl[];
  interfaces: InterfaceDecl[];
  versions: TemplateVersion[];
  nextVersion: number;
}

export interface PartSummary {
  templateId: string;
  versionId: string;
  /** Freeze of every point's local coordinate (the substituted internal shape). */
  local: Record<string, { x: Frac; y: Frac }>;
  /** Named interface points with frozen local coordinates and a stable identity token. */
  interfaces: Array<{ name: string; pointId: string; x: Frac; y: Frac; identity: string }>;
  /** Reference point whose local coordinates anchor a translation. */
  originPointId: string;
  /** How many internal equations this summary stands in for. */
  internalEquationCount: number;
  /** Structural fingerprint: params + interface definitions + binding. */
  fingerprint: string;
}

export interface TemplateVersion {
  id: string;
  templateId: string;
  version: number;
  /** Parameter values fixed by this version. */
  params: Record<string, Frac>;
  /** Solved local document; this is the frozen shape all instances share. */
  doc: SketchDoc;
  summary: PartSummary;
  publishedAt: string;
}

export interface AssemblyInstance {
  id: string;
  name: string;
  templateId: string;
  /** Fixed template version this instance references. */
  versionId: string;
  /** Parameter values mirror the referenced version (kept for provenance). */
  params: Record<string, string>;
  /** Translation only. No rotation / scale. */
  tx: Frac;
  ty: Frac;
}

export type AssemblyAxis = 'x' | 'y';

/** Reference to a named interface point on a specific instance. */
export interface InterfaceRef {
  instance: string;
  iface: string;
}

export interface PinConstraint {
  kind: 'pin';
  id: string;
  instance: string;
  tx: Frac;
  ty: Frac;
}

export interface SameXConstraint {
  kind: 'sameX';
  id: string;
  a: InterfaceRef;
  b: InterfaceRef;
}

export interface SameYConstraint {
  kind: 'sameY';
  id: string;
  a: InterfaceRef;
  b: InterfaceRef;
}

/** Directed world-coordinate difference: worldX(b) - worldX(a) = delta. */
export interface HorizConstraint {
  kind: 'horiz';
  id: string;
  a: InterfaceRef;
  b: InterfaceRef;
  delta: Frac;
}

/** Directed world-coordinate difference: worldY(b) - worldY(a) = delta. */
export interface VertConstraint {
  kind: 'vert';
  id: string;
  a: InterfaceRef;
  b: InterfaceRef;
  delta: Frac;
}

export type AssemblyConstraint = PinConstraint | SameXConstraint | SameYConstraint | HorizConstraint | VertConstraint;

export type AssemblyConstraintDraft =
  | Omit<PinConstraint, 'id'>
  | Omit<SameXConstraint, 'id'>
  | Omit<SameYConstraint, 'id'>
  | Omit<HorizConstraint, 'id'>
  | Omit<VertConstraint, 'id'>;

export interface ReleaseInstance {
  id: string;
  name: string;
  templateId: string;
  templateName: string;
  versionId: string;
  version: number;
  params: Record<string, string>;
  tx: Frac;
  ty: Frac;
  /** Frozen local shape captured at release time (never recomputed). */
  local: Record<string, { x: Frac; y: Frac }>;
  interfaces: Array<{ name: string; pointId: string; identity: string; x: Frac; y: Frac }>;
}

/** An immutable snapshot: adopting a new template version never rewrites it. */
export interface AssemblyRelease {
  id: string;
  label: string;
  at: string;
  method: SolveMethod;
  instances: ReleaseInstance[];
  constraints: AssemblyConstraint[];
}

export interface AdoptionRecord {
  at: string;
  templateId: string;
  templateName: string;
  toVersionId: string;
  toVersion: number;
  /** Instance id -> what it referenced before the adoption. */
  from: Record<string, { versionId: string; params: Record<string, string> }>;
  affected: string[];
}

export interface AssemblyDoc {
  id: string;
  name: string;
  templates: PartTemplate[];
  instances: AssemblyInstance[];
  constraints: AssemblyConstraint[];
  nextInstance: number;
  nextConstraint: number;
  releases: AssemblyRelease[];
  adoptions: AdoptionRecord[];
  createdAt: string;
  updatedAt: string;
}

export type SolveMethod = 'global' | 'interface';

export type IssueScope =
  | 'missing-interface'
  | 'missing-template'
  | 'template-unsolvable'
  | 'instance-conflict'
  | 'identity-change'
  | 'params-mismatch'
  | 'stale-release-ref';

export interface AssemblyIssue {
  scope: IssueScope;
  /** Where the problem lives: instance id, constraint id, template id. */
  subject: string;
  message: string;
}

// ---------------------------------------------------------------------------
// Construction helpers
// ---------------------------------------------------------------------------

export function newAssemblyDoc(name = '装配视图'): AssemblyDoc {
  const stamp = nowIso();
  return {
    id: `asm-${stamp}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    templates: [],
    instances: [],
    constraints: [],
    nextInstance: 1,
    nextConstraint: 1,
    releases: [],
    adoptions: [],
    createdAt: stamp,
    updatedAt: stamp,
  };
}

export function cloneAssembly(doc: AssemblyDoc): AssemblyDoc {
  return {
    ...doc,
    templates: doc.templates.map(cloneTemplate),
    instances: doc.instances.map((i) => ({ ...i, params: { ...i.params }, tx: i.tx, ty: i.ty })),
    constraints: doc.constraints.map((c) => cloneConstraint(c)),
    releases: doc.releases.map(cloneRelease),
    adoptions: doc.adoptions.map((a) => ({ ...a, from: cloneFrom(a.from), affected: a.affected.slice() })),
  };
}

function cloneFrom(from: Record<string, { versionId: string; params: Record<string, string> }>) {
  const out: Record<string, { versionId: string; params: Record<string, string> }> = {};
  for (const [id, v] of Object.entries(from)) out[id] = { versionId: v.versionId, params: { ...v.params } };
  return out;
}

export function cloneTemplate(t: PartTemplate): PartTemplate {
  return {
    ...t,
    baseDoc: cloneDoc(t.baseDoc),
    params: t.params.map((p) => ({ ...p })),
    interfaces: t.interfaces.map((i) => ({ ...i })),
    versions: t.versions.map(cloneVersion),
  };
}

export function cloneVersion(v: TemplateVersion): TemplateVersion {
  return { ...v, params: { ...v.params }, doc: cloneDoc(v.doc), summary: cloneSummary(v.summary) };
}

export function cloneSummary(s: PartSummary): PartSummary {
  const local: Record<string, { x: Frac; y: Frac }> = {};
  for (const [id, p] of Object.entries(s.local)) local[id] = { x: p.x, y: p.y };
  return {
    ...s,
    local,
    interfaces: s.interfaces.map((i) => ({ ...i })),
  };
}

function cloneConstraint(c: AssemblyConstraint): AssemblyConstraint {
  const copy: AssemblyConstraint = { ...c };
  if ('delta' in copy) copy.delta = copy.delta;
  return copy;
}

function cloneRelease(r: AssemblyRelease): AssemblyRelease {
  return {
    ...r,
    instances: r.instances.map((i) => ({
      ...i,
      params: { ...i.params },
      local: Object.fromEntries(Object.entries(i.local).map(([k, v]) => [k, { x: v.x, y: v.y }])),
      interfaces: i.interfaces.map((f) => ({ ...f })),
    })),
    constraints: r.constraints.map(cloneConstraint),
  };
}

export function touchAssembly(doc: AssemblyDoc): AssemblyDoc {
  return { ...doc, updatedAt: nowIso() };
}

export const instanceId = (n: number) => `I${n}`;
export const constraintId = (n: number) => `A${n}`;

export function findTemplate(doc: AssemblyDoc, id: string): PartTemplate | undefined {
  return doc.templates.find((t) => t.id === id);
}

export function findInstance(doc: AssemblyDoc, id: string): AssemblyInstance | undefined {
  return doc.instances.find((i) => i.id === id);
}

export function instanceName(doc: AssemblyDoc, id: string): string {
  return findInstance(doc, id)?.name ?? id;
}

export function findVersion(template: PartTemplate | undefined, versionId: string): TemplateVersion | undefined {
  return template?.versions.find((v) => v.id === versionId);
}

/** Resolve an instance's fixed version. */
export function instanceVersion(
  doc: AssemblyDoc,
  inst: Pick<AssemblyInstance, 'templateId' | 'versionId'>,
): TemplateVersion | undefined {
  return findVersion(findTemplate(doc, inst.templateId), inst.versionId);
}

export function versionLabel(template: PartTemplate | undefined, versionId: string): string {
  const v = findVersion(template, versionId);
  return v ? `V${v.version}` : `${versionId}?`;
}

// ---------------------------------------------------------------------------
// Publishing a version (freezing the local shape)
// ---------------------------------------------------------------------------

export interface PublishResult {
  ok: boolean;
  template: PartTemplate;
  version?: TemplateVersion;
  issue?: AssemblyIssue;
}

/**
 * Publish a new template version. Parameter values override the bound
 * dimension constraints, the document is solved exactly, and the solved local
 * shape is frozen together with a reusable interface summary.
 *
 * Publishing is the ONLY place a template's shape can change; the assembly
 * solver can never do it.
 */
export function publishVersion(
  template: PartTemplate,
  params: Record<string, Frac>,
  now = nowIso(),
): PublishResult {
  const doc = cloneDoc(template.baseDoc);
  const resolved: Record<string, Frac> = {};
  for (const decl of template.params) {
    const value = params[decl.name];
    if (!value) {
      const existing = doc.constraints.find((c) => c.id === decl.constraintId);
      if (existing && (existing.kind === 'horiz' || existing.kind === 'vert')) {
        resolved[decl.name] = existing.delta;
      }
      continue;
    }
    const idx = doc.constraints.findIndex((c) => c.id === decl.constraintId);
    if (idx < 0) {
      return {
        ok: false,
        template,
        issue: {
          scope: 'template-unsolvable',
          subject: `${template.id}:${decl.constraintId}`,
          message: `参数「${decl.name}」绑定的约束 ${decl.constraintId} 不存在`,
        },
      };
    }
    const c = doc.constraints[idx];
    if (c.kind !== 'horiz' && c.kind !== 'vert') {
      return {
        ok: false,
        template,
        issue: {
          scope: 'template-unsolvable',
          subject: `${template.id}:${decl.constraintId}`,
          message: `参数「${decl.name}」只能驱动有向水平/竖直尺寸`,
        },
      };
    }
    doc.constraints[idx] = { ...c, delta: value };
    resolved[decl.name] = value;
  }

  const check = validateDocument(doc);
  if (!check.ok) {
    return {
      ok: false,
      template,
      issue: {
        scope: 'template-unsolvable',
        subject: template.id,
        message: `模板「${template.name}」在这组参数下无解：${check.witness?.ids.join(', ') ?? '约束矛盾'}`,
      },
    };
  }
  const solved = solveDocument(doc);
  if (solved.status === 'inconsistent') {
    return {
      ok: false,
      template,
      issue: {
        scope: 'template-unsolvable',
        subject: template.id,
        message: `模板「${template.name}」在这组参数下无解`,
      },
    };
  }

  const version: number = template.nextVersion;
  const versionId = `V${version}`;
  const fingerprint = summaryFingerprint(template, resolved);
  const summary = buildSummary(template, versionId, solved.doc, fingerprint);
  const frozen: TemplateVersion = {
    id: versionId,
    templateId: template.id,
    version,
    params: resolved,
    doc: solved.doc,
    summary,
    publishedAt: now,
  };
  const nextTemplate: PartTemplate = {
    ...cloneTemplate(template),
    nextVersion: version + 1,
    versions: [...template.versions.map(cloneVersion), frozen],
  };
  return { ok: true, template: nextTemplate, version: frozen };
}

export function summaryFingerprint(template: PartTemplate, params: Record<string, Frac>): string {
  const paramPart = Object.entries(params)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v.toCanonical()}`)
    .join(',');
  const ifacePart = template.interfaces
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((i) => `${i.name}@${i.pointId}`)
    .join(',');
  const bindPart = template.params
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((p) => `${p.name}->${p.constraintId}`)
    .join(',');
  return `${template.id}|p:${paramPart}|i:${ifacePart}|b:${bindPart}`;
}

function buildSummary(
  template: PartTemplate,
  versionId: string,
  solved: SketchDoc,
  fingerprint: string,
): PartSummary {
  const local: Record<string, { x: Frac; y: Frac }> = {};
  for (const p of solved.points) local[p.id] = { x: p.x, y: p.y };
  const interfaces = template.interfaces.map((decl) => {
    const p = findPoint(solved, decl.pointId);
    return {
      name: decl.name,
      pointId: decl.pointId,
      x: p ? p.x : ZERO,
      y: p ? p.y : ZERO,
      identity: interfaceIdentity(template, decl),
    };
  });
  const originPointId = pickOriginPoint(template, solved);
  return {
    templateId: template.id,
    versionId,
    local,
    interfaces,
    originPointId,
    internalEquationCount: compileSystem(solved).equations.length,
    fingerprint,
  };
}

/** A stable identity for an interface: the template id plus the point it names. */
export function interfaceIdentity(template: PartTemplate, decl: InterfaceDecl): string {
  return `${template.id}#${decl.pointId}`;
}

function pickOriginPoint(template: PartTemplate, solved: SketchDoc): string {
  const origin = template.interfaces.find((i) => i.name === '原点' || i.name === 'origin');
  if (origin && findPoint(solved, origin.pointId)) return origin.pointId;
  if (template.interfaces.length && findPoint(solved, template.interfaces[0].pointId)) {
    return template.interfaces[0].pointId;
  }
  return solved.points[0]?.id ?? '';
}

// ---------------------------------------------------------------------------
// Summary reuse scope (the "重建范围" report)
// ---------------------------------------------------------------------------

export interface SummaryScope {
  /** Distinct summaries that must exist (one per distinct fingerprint). */
  uniqueSummaries: number;
  /** Total instance references to a summary. */
  instanceRefs: number;
  /** References served by an already-built summary (identical parts). */
  reused: number;
  /** Instances whose version is newly built relative to a baseline (if given). */
  rebuilt: string[];
  /** fingerprint -> instance ids using it. */
  groups: Array<{ fingerprint: string; versionId: string; instances: string[] }>;
}

/**
 * Compute how many distinct summaries the current instances need. Ten
 * identical parts sharing one version resolve to ONE summary reused 10 times;
 * a differently parameterised part adds a second summary.
 */
export function summaryScope(doc: AssemblyDoc, baseline?: Map<string, string>): SummaryScope {
  const byFingerprint = new Map<string, { versionId: string; instances: string[] }>();
  let refs = 0;
  const rebuilt: string[] = [];
  for (const inst of doc.instances) {
    const version = instanceVersion(doc, inst);
    if (!version) continue;
    refs += 1;
    const existing = byFingerprint.get(version.summary.fingerprint);
    if (existing) existing.instances.push(inst.id);
    else byFingerprint.set(version.summary.fingerprint, { versionId: version.id, instances: [inst.id] });
    if (baseline && baseline.get(inst.id) !== version.id) rebuilt.push(inst.id);
  }
  const groups = [...byFingerprint.entries()].map(([fingerprint, v]) => ({
    fingerprint,
    versionId: v.versionId,
    instances: v.instances,
  }));
  return {
    uniqueSummaries: groups.length,
    instanceRefs: refs,
    reused: refs - groups.length,
    rebuilt,
    groups,
  };
}

// ---------------------------------------------------------------------------
// Interface resolution & provenance
// ---------------------------------------------------------------------------

export interface ResolvedInterface {
  instance: AssemblyInstance;
  version: TemplateVersion;
  name: string;
  pointId: string;
  x: Frac;
  y: Frac;
  identity: string;
}

export function resolveInterface(
  doc: AssemblyDoc,
  ref: InterfaceRef,
): ResolvedInterface | { error: AssemblyIssue } {
  const inst = findInstance(doc, ref.instance);
  if (!inst) {
    return {
      error: { scope: 'missing-interface', subject: `?→${ref.instance}.${ref.iface}`, message: '约束引用了不存在的实例' },
    };
  }
  const template = findTemplate(doc, inst.templateId);
  if (!template) {
    return {
      error: { scope: 'missing-template', subject: inst.id, message: `实例 ${inst.name} 的模板 ${inst.templateId} 不存在` },
    };
  }
  const version = findVersion(template, inst.versionId);
  if (!version) {
    return {
      error: { scope: 'missing-template', subject: inst.id, message: `实例 ${inst.name} 的版本 ${inst.versionId} 不存在` },
    };
  }
  const iface = version.summary.interfaces.find((i) => i.name === ref.iface);
  if (!iface) {
    return {
      error: {
        scope: 'missing-interface',
        subject: `${ref.instance}.${ref.iface}`,
        message: `接口「${ref.iface}」不在实例 ${inst.name} 的模板版本 ${version.id} 中`,
      },
    };
  }
  return { instance: inst, version, name: iface.name, pointId: iface.pointId, x: iface.x, y: iface.y, identity: iface.identity };
}

/**
 * Verify that every instance still traces back to a real template version with
 * matching parameters, that interfaces have not silently changed identity, and
 * that constraints reference live interfaces. Used after delete/undo/reopen.
 */
export function verifyProvenance(doc: AssemblyDoc): AssemblyIssue[] {
  const issues: AssemblyIssue[] = [];
  for (const inst of doc.instances) {
    const template = findTemplate(doc, inst.templateId);
    if (!template) {
      issues.push({ scope: 'missing-template', subject: inst.id, message: `实例 ${inst.name} 的模板已删除` });
      continue;
    }
    const version = findVersion(template, inst.versionId);
    if (!version) {
      issues.push({
        scope: 'missing-template',
        subject: inst.id,
        message: `实例 ${inst.name} 引用的版本 ${inst.versionId} 不存在（模板来源失效）`,
      });
      continue;
    }
    for (const [name, value] of Object.entries(inst.params)) {
      const vp = version.params[name];
      if (!vp || vp.toCanonical() !== value) {
        issues.push({
          scope: 'params-mismatch',
          subject: `${inst.id}:${name}`,
          message: `实例 ${inst.name} 记录的参数 ${name}=${value} 与版本 ${version.id} 的 ${vp?.toCanonical() ?? '缺失'} 不一致`,
        });
      }
    }
  }
  // Identity change: template's interface declaration no longer names the same
  // point as a version the instances actually use.
  for (const template of doc.templates) {
    for (const decl of template.interfaces) {
      for (const version of template.versions) {
        const snap = version.summary.interfaces.find((i) => i.name === decl.name);
        if (snap && snap.pointId !== decl.pointId) {
          const users = doc.instances.filter((i) => i.templateId === template.id && i.versionId === version.id);
          if (users.length) {
            issues.push({
              scope: 'identity-change',
              subject: `${template.id}:${decl.name}`,
              message: `接口「${decl.name}」在模板中已改指 ${decl.pointId}，但 ${version.id} 仍绑定 ${snap.pointId}（${users.map((u) => u.name).join('、')}）`,
            });
          }
        }
      }
    }
  }
  // Dangling constraint references.
  for (const c of doc.constraints) {
    for (const ref of constraintRefs(c)) {
      const r = resolveInterface(doc, ref);
      if ('error' in r) {
        if (!issues.some((i) => i.subject === r.error.subject)) issues.push(r.error);
      }
    }
  }
  return issues;
}

export function constraintRefs(c: AssemblyConstraint): InterfaceRef[] {
  switch (c.kind) {
    case 'pin':
      return [];
    case 'sameX':
    case 'sameY':
    case 'horiz':
    case 'vert':
      return [c.a, c.b];
    default:
      return [];
  }
}

export function constraintLabel(doc: AssemblyDoc, c: AssemblyConstraint): string {
  const ref = (r: InterfaceRef) => `${instanceName(doc, r.instance)}.${r.iface}`;
  switch (c.kind) {
    case 'pin':
      return `固定实例 ${instanceName(doc, c.instance)} 平移 = (${c.tx.toDisplay()}, ${c.ty.toDisplay()})`;
    case 'sameX':
      return `${ref(c.a)} 与 ${ref(c.b)} 同世界 X`;
    case 'sameY':
      return `${ref(c.a)} 与 ${ref(c.b)} 同世界 Y`;
    case 'horiz':
      return `${ref(c.b)} 在 ${ref(c.a)} 右方 ${c.delta.toDisplay()}`;
    case 'vert':
      return `${ref(c.b)} 在 ${ref(c.a)} 上方 ${c.delta.toDisplay()}`;
    default:
      return '未知装配约束';
  }
}

export function describeInstance(doc: AssemblyDoc, inst: AssemblyInstance): string {
  const t = findTemplate(doc, inst.templateId);
  const v = findVersion(t, inst.versionId);
  return `${inst.name} = ${t?.name ?? inst.templateId} ${v ? `V${v.version}` : inst.versionId} @ (${inst.tx.toDisplay()}, ${inst.ty.toDisplay()})`;
}
