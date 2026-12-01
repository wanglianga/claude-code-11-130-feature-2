import { Frac } from './fraction';
import {
  AssemblyDoc,
  AdoptionRecord,
  PartTemplate,
  SolveMethod,
  cloneAssembly,
  cloneTemplate,
  instanceVersion,
  publishVersion,
  summaryScope,
  touchAssembly,
  verifyProvenance,
} from './assembly';
import type { AssemblyIssue, PartSummary } from './assembly';
import { applyTranslation, solveAssembly } from './assemblySolver';
import { cloneDoc, findPoint } from './model';

export interface AdoptRequest {
  templateId: string;
  versionId: string;
  /** Defaults to every instance currently referencing this template. */
  instanceIds?: string[];
}

export interface AdoptionPreview {
  ok: boolean;
  templateId: string;
  versionId: string;
  affected: string[];
  /** Instance-by-instance before/after origin world position. */
  movements: Array<{ instance: string; before: { x: string; y: string }; after: { x: string; y: string } }>;
  /** Unsatisfiable assembly constraints (ids) under the new version(s). */
  unsatisfiable: Array<{ id: string; label: string }>;
  issues: AssemblyIssue[];
  /** Summary rebuild scope before -> after. */
  summariesBefore: number;
  summariesAfter: number;
  rebuiltInstances: string[];
  /** The candidate document, ready to commit if `ok`. */
  candidate: AssemblyDoc;
}

function paramsOf(version: { params: Record<string, Frac> }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(version.params)) out[k] = v.toCanonical();
  return out;
}

function originOf(doc: AssemblyDoc, instId: string): { x: Frac; y: Frac } | null {
  const inst = doc.instances.find((i) => i.id === instId);
  const version = inst ? instanceVersion(doc, inst) : undefined;
  if (!inst || !version) return null;
  const local = version.summary.local[version.summary.originPointId];
  if (local) return { x: local.x.add(inst.tx), y: local.y.add(inst.ty) };
  const first = version.summary.interfaces[0];
  return first ? { x: first.x.add(inst.tx), y: first.y.add(inst.ty) } : null;
}

/** Repoint the given instances to a version (and mirror its parameter values). */
export function repointInstances(doc: AssemblyDoc, templateId: string, versionId: string, instanceIds: string[]): AssemblyDoc {
  const next = cloneAssembly(doc);
  const template = next.templates.find((t) => t.id === templateId);
  const version = template?.versions.find((v) => v.id === versionId);
  if (!template || !version) return next;
  const params = paramsOf(version);
  next.instances = next.instances.map((inst) => {
    if (inst.templateId !== templateId || !instanceIds.includes(inst.id)) return inst;
    return { ...inst, versionId, params: { ...params } };
  });
  return next;
}

/**
 * Preview adopting a newly published version. The candidate instance set and
 * its solve are computed, but the input document is not mutated. The call
 * reports every affected instance and every unsatisfiable interface constraint
 * so the user can confirm the whole set at once.
 */
export function previewAdoption(doc: AssemblyDoc, req: AdoptRequest, method: SolveMethod): AdoptionPreview {
  const template = doc.templates.find((t) => t.id === req.templateId);
  const version = template?.versions.find((v) => v.id === req.versionId);
  if (!template || !version) {
    return {
      ok: false,
      templateId: req.templateId,
      versionId: req.versionId,
      affected: [],
      movements: [],
      unsatisfiable: [],
      issues: [{ scope: 'missing-template', subject: req.templateId, message: '模板或版本不存在，无法预览采用' }],
      summariesBefore: summaryScope(doc).uniqueSummaries,
      summariesAfter: summaryScope(doc).uniqueSummaries,
      rebuiltInstances: [],
      candidate: doc,
    };
  }
  const targets = (req.instanceIds ?? doc.instances.filter((i) => i.templateId === req.templateId).map((i) => i.id)).slice();
  const before = summaryScope(doc).uniqueSummaries;
  const candidateBase = repointInstances(doc, req.templateId, req.versionId, targets);

  const solved = solveAssembly({ doc: candidateBase, method });
  const issues = solved.issues.slice();
  let candidate = candidateBase;
  let unsatisfiable: AdoptionPreview['unsatisfiable'] = [];
  if (!solved.ok) {
    // Report each unsatisfiable constraint located by the solver.
    const badIds = new Set<string>();
    for (const issue of issues) {
      if (issue.scope !== 'instance-conflict') continue;
      for (const id of issue.subject.split(',')) if (id) badIds.add(id);
    }
    unsatisfiable = candidateBase.constraints
      .filter((c) => badIds.has(c.id))
      .map((c) => ({ id: c.id, label: describeConstraintText(candidateBase, c) }));
  } else {
    const applied = applyTranslation(candidateBase, solved.tx, solved.ty);
    if (applied.ok) candidate = applied.doc;
  }

  const after = summaryScope(candidate).uniqueSummaries;
  const baseline = new Map<string, string>();
  for (const i of doc.instances) baseline.set(i.id, i.versionId);
  const rebuiltInstances = summaryScope(candidate, baseline).rebuilt;

  const movements = targets.map((id) => {
    const b = originOf(doc, id);
    const a = originOf(candidate, id);
    return {
      instance: id,
      before: { x: b?.x.toCanonical() ?? '?', y: b?.y.toCanonical() ?? '?' },
      after: { x: a?.x.toCanonical() ?? '?', y: a?.y.toCanonical() ?? '?' },
    };
  });

  return {
    ok: solved.ok && issues.length === 0,
    templateId: req.templateId,
    versionId: req.versionId,
    affected: targets,
    movements,
    unsatisfiable,
    issues,
    summariesBefore: before,
    summariesAfter: after,
    rebuiltInstances,
    candidate,
  };
}

/**
 * Apply an adoption atomically. Refuses the whole operation if the preview
 * is infeasible — never updates a partial subset of instances.
 */
export function applyAdoption(
  doc: AssemblyDoc,
  preview: AdoptionPreview,
): { ok: boolean; doc: AssemblyDoc; issues: AssemblyIssue[] } {
  if (!preview.ok) return { ok: false, doc, issues: preview.issues };
  const template = preview.candidate.templates.find((t) => t.id === preview.templateId);
  if (!template) {
    return { ok: false, doc, issues: [{ scope: 'missing-template', subject: preview.templateId, message: '模板不存在' }] };
  }
  const next = cloneAssembly(preview.candidate);
  const from: AdoptionRecord['from'] = {};
  for (const id of preview.affected) {
    const inst = doc.instances.find((i) => i.id === id);
    if (inst) from[id] = { versionId: inst.versionId, params: { ...inst.params } };
  }
  const record: AdoptionRecord = {
    at: new Date().toISOString(),
    templateId: preview.templateId,
    templateName: template.name,
    toVersionId: preview.versionId,
    toVersion: template.versions.find((v) => v.id === preview.versionId)?.version ?? 0,
    from,
    affected: preview.affected.slice(),
  };
  next.adoptions = [...next.adoptions, record];
  return { ok: true, doc: touchAssembly(next), issues: [] };
}

function describeConstraintText(doc: AssemblyDoc, c: AssemblyDoc['constraints'][number]): string {
  const nm = (id: string) => doc.instances.find((i) => i.id === id)?.name ?? id;
  switch (c.kind) {
    case 'pin':
      return `固定 ${nm(c.instance)}`;
    case 'sameX':
      return `${nm(c.a.instance)}.${c.a.iface} ≈ ${nm(c.b.instance)}.${c.b.iface} (X)`;
    case 'sameY':
      return `${nm(c.a.instance)}.${c.a.iface} ≈ ${nm(c.b.instance)}.${c.b.iface} (Y)`;
    case 'horiz':
      return `${nm(c.b.instance)}.${c.b.iface} = ${nm(c.a.instance)}.${c.a.iface} + ${c.delta.toDisplay()}`;
    case 'vert':
      return `${nm(c.b.instance)}.${c.b.iface} = ${nm(c.a.instance)}.${c.a.iface} + ${c.delta.toDisplay()}`;
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------
// Template edits that feed publishing
// ---------------------------------------------------------------------------

/**
 * Change a bound dimension's *default* value in the template's base sketch.
 * This is what "把模板宽改成5" does before publishing a version.
 */
export function setTemplateDimensionDefault(
  template: PartTemplate,
  constraintId: string,
  value: Frac,
): { ok: boolean; template: PartTemplate; issue?: AssemblyIssue } {
  const baseDoc = cloneDoc(template.baseDoc);
  const idx = baseDoc.constraints.findIndex((c) => c.id === constraintId);
  if (idx < 0) {
    return {
      ok: false,
      template,
      issue: { scope: 'template-unsolvable', subject: `${template.id}:${constraintId}`, message: `约束 ${constraintId} 不存在` },
    };
  }
  const c = baseDoc.constraints[idx];
  if (c.kind !== 'horiz' && c.kind !== 'vert') {
    return {
      ok: false,
      template,
      issue: { scope: 'template-unsolvable', subject: constraintId, message: '只能修改有向水平/竖直尺寸' },
    };
  }
  baseDoc.constraints[idx] = { ...c, delta: value };
  return { ok: true, template: { ...cloneTemplate(template), baseDoc } };
}

/** Change an arbitrary (non-parameter) internal dimension of the template. */
export function setTemplateInternalDimension(
  template: PartTemplate,
  constraintId: string,
  value: Frac,
): { ok: boolean; template: PartTemplate; issue?: AssemblyIssue } {
  return setTemplateDimensionDefault(template, constraintId, value);
}

/** Rename/rebind an interface declaration (used to demonstrate identity change). */
export function rebindInterface(
  template: PartTemplate,
  ifaceName: string,
  pointId: string,
): { ok: boolean; template: PartTemplate; issue?: AssemblyIssue } {
  if (!findPoint(template.baseDoc, pointId)) {
    return {
      ok: false,
      template,
      issue: { scope: 'missing-interface', subject: `${template.id}:${ifaceName}`, message: `点 ${pointId} 不存在` },
    };
  }
  const next = cloneTemplate(template);
  next.interfaces = next.interfaces.map((i) => (i.name === ifaceName ? { ...i, pointId } : i));
  return { ok: true, template: next };
}

// ---------------------------------------------------------------------------
// Publish helpers used by UI/scenarios
// ---------------------------------------------------------------------------

/** Publish a version of `template` with the given parameter values. */
export function publishWith(template: PartTemplate, params: Record<string, Frac>) {
  return publishVersion(template, params);
}

/** Distinct parameter sets currently referenced by instances of a template. */
export function paramSetsInUse(doc: AssemblyDoc, templateId: string): Array<Record<string, Frac>> {
  const template = doc.templates.find((t) => t.id === templateId);
  if (!template) return [];
  const seen = new Set<string>();
  const out: Array<Record<string, Frac>> = [];
  for (const inst of doc.instances) {
    if (inst.templateId !== templateId) continue;
    const version = instanceVersion(doc, inst);
    if (!version) continue;
    const key = JSON.stringify(version.params, (_k, v) => (v && typeof v === 'object' && 'n' in v ? `${v.n}/${v.d}` : v));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(version.params);
  }
  return out;
}

/**
 * "Explicitly adopt the new template revision": re-publish the template for
 * every distinct parameter set currently in use (so differently parameterised
 * parts keep their parameters), then repoint each instance to the version
 * matching its params. Returns the new document plus a preview for each
 * affected group.
 */
export function reviseTemplateForAllInstances(
  doc: AssemblyDoc,
  templateId: string,
  mutate: (template: PartTemplate) => { ok: boolean; template: PartTemplate; issue?: AssemblyIssue },
  method: SolveMethod,
): { ok: boolean; doc: AssemblyDoc; issues: AssemblyIssue[]; previews: AdoptionPreview[]; template: PartTemplate | null } {
  const template = doc.templates.find((t) => t.id === templateId);
  if (!template) {
    return { ok: false, doc, issues: [{ scope: 'missing-template', subject: templateId, message: '模板不存在' }], previews: [], template: null };
  }
  const mutated = mutate(template);
  if (!mutated.ok) return { ok: false, doc, issues: mutated.issue ? [mutated.issue] : [], previews: [], template: null };

  const paramSets = paramSetsInUse(doc, templateId);
  let workingTemplate: PartTemplate = mutated.template;
  const publishedIds: Array<{ versionId: string; paramsKey: string }> = [];
  for (const params of paramSets) {
    const res = publishVersion(workingTemplate, params);
    if (!res.ok || !res.version) {
      return { ok: false, doc, issues: res.issue ? [res.issue] : [], previews: [], template: workingTemplate };
    }
    workingTemplate = res.template;
    // Map this published version's params to instances currently holding them.
    publishedIds.push({ versionId: res.version.id, paramsKey: JSON.stringify(params, (_k, v) => (v && typeof v === 'object' && 'n' in v ? `${v.n}/${v.d}` : v)) });
  }

  // Build a candidate doc with the new template and repointed instances.
  let candidateBase = cloneAssembly(doc);
  candidateBase.templates = candidateBase.templates.map((t) => (t.id === templateId ? cloneTemplate(workingTemplate) : t));
  for (const inst of candidateBase.instances) {
    if (inst.templateId !== templateId) continue;
    const version = instanceVersion(candidateBase, inst);
    if (!version) continue;
    const key = JSON.stringify(version.params, (_k, v) => (v && typeof v === 'object' && 'n' in v ? `${v.n}/${v.d}` : v));
    const match = publishedIds.find((p) => p.paramsKey === key);
    if (match) inst.versionId = match.versionId;
  }
  candidateBase = cloneAssembly(candidateBase);

  const solved = solveAssembly({ doc: candidateBase, method });
  const issues = solved.issues.slice();
  if (!solved.ok) {
    return { ok: false, doc, issues, previews: [], template: workingTemplate };
  }
  const applied = applyTranslation(candidateBase, solved.tx, solved.ty);
  const finalDoc = applied.ok ? applied.doc : candidateBase;

  const baseline = new Map<string, string>();
  for (const i of doc.instances) baseline.set(i.id, i.versionId);
  const rebuilt = summaryScope(finalDoc, baseline).rebuilt;

  const affected = doc.instances.filter((i) => i.templateId === templateId).map((i) => i.id);
  const preview: AdoptionPreview = {
    ok: true,
    templateId,
    versionId: workingTemplate.versions[workingTemplate.versions.length - 1].id,
    affected,
    movements: affected.map((id) => ({
      instance: id,
      before: originToStr(originOf(doc, id)),
      after: originToStr(originOf(finalDoc, id)),
    })),
    unsatisfiable: [],
    issues: [],
    summariesBefore: summaryScope(doc).uniqueSummaries,
    summariesAfter: summaryScope(finalDoc).uniqueSummaries,
    rebuiltInstances: rebuilt,
    candidate: finalDoc,
  };

  const from: AdoptionRecord['from'] = {};
  for (const id of affected) {
    const inst = doc.instances.find((i) => i.id === id);
    if (inst) from[id] = { versionId: inst.versionId, params: { ...inst.params } };
  }
  const lastVersion = workingTemplate.versions[workingTemplate.versions.length - 1];
  const withRecord = cloneAssembly(finalDoc);
  withRecord.adoptions = [
    ...withRecord.adoptions,
    {
      at: new Date().toISOString(),
      templateId,
      templateName: workingTemplate.name,
      toVersionId: lastVersion.id,
      toVersion: lastVersion.version,
      from,
      affected: affected.slice(),
    },
  ];
  void verifyProvenance(withRecord);
  return { ok: true, doc: touchAssembly(withRecord), issues: [], previews: [preview], template: workingTemplate };
}

function originToStr(o: { x: Frac; y: Frac } | null): { x: string; y: string } {
  return { x: o?.x.toCanonical() ?? '?', y: o?.y.toCanonical() ?? '?' };
}

export interface ReleaseCompare {
  matched: boolean;
  mismatches: Array<{ instance: string; release: { x: string; y: string }; current: { x: string; y: string } }>;
  releaseVersion: string;
  currentVersion: string;
}

/**
 * Compare a published release snapshot against the current committed doc.
 * A live adoption must never rewrite the release: this checks the stored
 * snapshot's instance origins against what a frozen release would show.
 */
export function compareRelease(doc: AssemblyDoc, releaseIndex: number, instanceIdToCompare: string): ReleaseCompare {
  const release = doc.releases[releaseIndex];
  if (!release) return { matched: false, mismatches: [], releaseVersion: '?', currentVersion: '?' };
  const rel = release.instances.find((i) => i.id === instanceIdToCompare);
  const cur = originOf(doc, instanceIdToCompare);
  const relOrigin = rel ? (rel.local[releaseOriginPoint(rel)] ?? null) : null;
  const releasePos = rel && relOrigin ? { x: relOrigin.x.add(rel.tx), y: relOrigin.y.add(rel.ty) } : null;
  const currentPos = cur;
  const inst = doc.instances.find((i) => i.id === instanceIdToCompare);
  const currentVersion = inst ? inst.versionId : '?';
  const releaseVersion = rel ? rel.versionId : '?';
  const matched = Boolean(releasePos && currentPos && releasePos.x.eq(currentPos.x) && releasePos.y.eq(currentPos.y));
  return {
    matched,
    mismatches: matched
      ? []
      : [
          {
            instance: instanceIdToCompare,
            release: { x: releasePos?.x.toCanonical() ?? '?', y: releasePos?.y.toCanonical() ?? '?' },
            current: { x: currentPos?.x.toCanonical() ?? '?', y: currentPos?.y.toCanonical() ?? '?' },
          },
        ],
    releaseVersion,
    currentVersion,
  };
}

function releaseOriginPoint(rel: { local: Record<string, { x: Frac; y: Frac }>; interfaces: Array<{ name: string; pointId: string }> }): string {
  const origin = rel.interfaces.find((i) => i.name === '原点' || i.name === 'origin');
  return origin ? origin.pointId : rel.interfaces[0]?.pointId ?? Object.keys(rel.local)[0] ?? '';
}

export type { PartSummary };
