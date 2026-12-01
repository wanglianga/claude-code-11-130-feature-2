import { Frac, f } from './fraction';
import {
  AdoptionRecord,
  AssemblyConstraint,
  AssemblyDoc,
  AssemblyRelease,
  InterfaceRef,
  PartSummary,
  PartTemplate,
  ReleaseInstance,
  TemplateVersion,
  newAssemblyDoc,
  verifyProvenance,
} from './assembly';
import { deserializeDoc, serializeDoc } from './serialize';
import { SketchDoc } from './model';

/**
 * JSON round-trip for an assembly project. Everything is persisted as canonical
 * rational strings so reopening can never drift through floating point. All
 * per-part local projects are embedded, so the assembly is self-contained.
 *
 * On load the document is rebuilt then `verifyProvenance` is run; any mismatch
 * (a version that no longer matches its template, a parameter that disagrees,
 * an identity change) is surfaced instead of silently accepted.
 */

export const ASSEMBLY_FORMAT = 'parametric-assembly-project';
export const ASSEMBLY_VERSION = 1;

interface SPoint {
  x: string;
  y: string;
}
interface SInterface {
  name: string;
  pointId: string;
  identity: string;
  x: string;
  y: string;
}
interface SSummary {
  templateId: string;
  versionId: string;
  local: Record<string, SPoint>;
  interfaces: SInterface[];
  originPointId: string;
  internalEquationCount: number;
  fingerprint: string;
}
interface SVersion {
  id: string;
  templateId: string;
  version: number;
  params: Record<string, string>;
  doc: ReturnType<typeof serializeDoc>;
  summary: SSummary;
  publishedAt: string;
}
interface STemplate {
  id: string;
  name: string;
  baseDoc: ReturnType<typeof serializeDoc>;
  params: Array<{ name: string; constraintId: string }>;
  interfaces: Array<{ name: string; pointId: string }>;
  versions: SVersion[];
  nextVersion: number;
}
interface SInstance {
  id: string;
  name: string;
  templateId: string;
  versionId: string;
  params: Record<string, string>;
  tx: string;
  ty: string;
}
type SConstraint = Record<string, unknown> & { kind: string; id: string };
interface SRelease {
  id: string;
  label: string;
  at: string;
  method: 'global' | 'interface';
  instances: Array<{
    id: string;
    name: string;
    templateId: string;
    templateName: string;
    versionId: string;
    version: number;
    params: Record<string, string>;
    tx: string;
    ty: string;
    local: Record<string, SPoint>;
    interfaces: SInterface[];
  }>;
  constraints: SConstraint[];
}

export interface SerializedAssembly {
  format: string;
  version: number;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  templates: STemplate[];
  instances: SInstance[];
  constraints: SConstraint[];
  nextInstance: number;
  nextConstraint: number;
  releases: SRelease[];
  adoptions: AdoptionRecord[];
  meta?: { savedAt?: string; note?: string };
}

function sPoint(p: { x: Frac; y: Frac }): SPoint {
  return { x: p.x.toCanonical(), y: p.y.toCanonical() };
}
function sParams(params: Record<string, Frac>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) out[k] = v.toCanonical();
  return out;
}
function sSummary(s: PartSummary): SSummary {
  return {
    templateId: s.templateId,
    versionId: s.versionId,
    local: Object.fromEntries(Object.entries(s.local).map(([k, p]) => [k, sPoint(p)])),
    interfaces: s.interfaces.map((i) => ({ name: i.name, pointId: i.pointId, identity: i.identity, x: i.x.toCanonical(), y: i.y.toCanonical() })),
    originPointId: s.originPointId,
    internalEquationCount: s.internalEquationCount,
    fingerprint: s.fingerprint,
  };
}
function sConstraint(c: AssemblyConstraint): SConstraint {
  const base = { kind: c.kind, id: c.id };
  switch (c.kind) {
    case 'pin':
      return { ...base, instance: c.instance, tx: c.tx.toCanonical(), ty: c.ty.toCanonical() };
    case 'sameX':
    case 'sameY':
      return { ...base, a: c.a, b: c.b };
    case 'horiz':
    case 'vert':
      return { ...base, a: c.a, b: c.b, delta: c.delta.toCanonical() };
    default:
      return base;
  }
}
function sRelease(r: AssemblyRelease): SRelease {
  return {
    id: r.id,
    label: r.label,
    at: r.at,
    method: r.method,
    instances: r.instances.map((i) => ({
      id: i.id,
      name: i.name,
      templateId: i.templateId,
      templateName: i.templateName,
      versionId: i.versionId,
      version: i.version,
      params: { ...i.params },
      tx: i.tx.toCanonical(),
      ty: i.ty.toCanonical(),
      local: Object.fromEntries(Object.entries(i.local).map(([k, p]) => [k, sPoint(p)])),
      interfaces: i.interfaces.map((f2) => ({ name: f2.name, pointId: f2.pointId, identity: f2.identity, x: f2.x.toCanonical(), y: f2.y.toCanonical() })),
    })),
    constraints: r.constraints.map(sConstraint),
  };
}

export function serializeAssembly(doc: AssemblyDoc, note?: string): SerializedAssembly {
  return {
    format: ASSEMBLY_FORMAT,
    version: ASSEMBLY_VERSION,
    id: doc.id,
    name: doc.name,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    templates: doc.templates.map((t) => ({
      id: t.id,
      name: t.name,
      baseDoc: serializeDoc(t.baseDoc),
      params: t.params.map((p) => ({ ...p })),
      interfaces: t.interfaces.map((i) => ({ ...i })),
      versions: t.versions.map((v) => ({
        id: v.id,
        templateId: v.templateId,
        version: v.version,
        params: sParams(v.params),
        doc: serializeDoc(v.doc),
        summary: sSummary(v.summary),
        publishedAt: v.publishedAt,
      })),
      nextVersion: t.nextVersion,
    })),
    instances: doc.instances.map((i) => ({
      id: i.id,
      name: i.name,
      templateId: i.templateId,
      versionId: i.versionId,
      params: { ...i.params },
      tx: i.tx.toCanonical(),
      ty: i.ty.toCanonical(),
    })),
    constraints: doc.constraints.map(sConstraint),
    nextInstance: doc.nextInstance,
    nextConstraint: doc.nextConstraint,
    releases: doc.releases.map(sRelease),
    adoptions: doc.adoptions,
    meta: { savedAt: new Date().toISOString(), note },
  };
}

function q(input: unknown, field: string): Frac {
  if (typeof input !== 'string') throw new Error(`装配文件字段 ${field} 必须是有理数字符串`);
  try {
    return f(input);
  } catch {
    throw new Error(`装配文件字段 ${field} 不是合法有理数: ${String(input)}`);
  }
}
function str(input: unknown, field: string): string {
  if (typeof input !== 'string' || !input) throw new Error(`装配文件字段 ${field} 缺失`);
  return input;
}
function ref(input: unknown, field: string): InterfaceRef {
  if (!input || typeof input !== 'object') throw new Error(`装配文件字段 ${field} 不是接口引用`);
  const r = input as Record<string, unknown>;
  return { instance: str(r.instance, `${field}.instance`), iface: str(r.iface, `${field}.iface`) };
}

function dConstraint(raw: SConstraint): AssemblyConstraint {
  const id = str(raw.id, 'constraint.id');
  const kind = str(raw.kind, 'constraint.kind');
  switch (kind) {
    case 'pin':
      return { kind, id, instance: str(raw.instance, 'pin.instance'), tx: q(raw.tx, 'pin.tx'), ty: q(raw.ty, 'pin.ty') };
    case 'sameX':
    case 'sameY':
      return { kind, id, a: ref(raw.a, `${kind}.a`), b: ref(raw.b, `${kind}.b`) };
    case 'horiz':
    case 'vert':
      return { kind, id, a: ref(raw.a, `${kind}.a`), b: ref(raw.b, `${kind}.b`), delta: q(raw.delta, `${kind}.delta`) };
    default:
      throw new Error(`未知装配约束类型: ${kind}`);
  }
}

function dSummary(raw: SSummary): PartSummary {
  const local: Record<string, { x: Frac; y: Frac }> = {};
  for (const [k, p] of Object.entries(raw.local)) local[k] = { x: q(p.x, `local.${k}.x`), y: q(p.y, `local.${k}.y`) };
  return {
    templateId: raw.templateId,
    versionId: raw.versionId,
    local,
    interfaces: raw.interfaces.map((i) => ({ name: i.name, pointId: i.pointId, identity: i.identity, x: q(i.x, `iface.${i.name}.x`), y: q(i.y, `iface.${i.name}.y`) })),
    originPointId: raw.originPointId,
    internalEquationCount: typeof raw.internalEquationCount === 'number' ? raw.internalEquationCount : 0,
    fingerprint: raw.fingerprint,
  };
}

function dVersion(raw: SVersion, templateId: string): TemplateVersion {
  const params: Record<string, Frac> = {};
  for (const [k, v] of Object.entries(raw.params)) params[k] = q(v, `version.${raw.id}.${k}`);
  const doc: SketchDoc = deserializeDoc(raw.doc);
  return {
    id: raw.id,
    templateId,
    version: raw.version,
    params,
    doc,
    summary: dSummary(raw.summary),
    publishedAt: raw.publishedAt,
  };
}

function dTemplate(raw: STemplate): PartTemplate {
  const baseDoc = deserializeDoc(raw.baseDoc);
  return {
    id: raw.id,
    name: raw.name,
    baseDoc,
    params: raw.params.map((p) => ({ ...p })),
    interfaces: raw.interfaces.map((i) => ({ ...i })),
    versions: raw.versions.map((v) => dVersion(v, raw.id)),
    nextVersion: typeof raw.nextVersion === 'number' ? raw.nextVersion : raw.versions.length + 1,
  };
}

function dRelease(raw: SRelease, di: (c: SConstraint) => AssemblyConstraint): AssemblyRelease {
  return {
    id: raw.id,
    label: raw.label,
    at: raw.at,
    method: raw.method === 'interface' ? 'interface' : 'global',
    instances: raw.instances.map((i) => {
      const local: Record<string, { x: Frac; y: Frac }> = {};
      for (const [k, p] of Object.entries(i.local)) local[k] = { x: q(p.x, `rel.local.${k}.x`), y: q(p.y, `rel.local.${k}.y`) };
      return {
        id: i.id,
        name: i.name,
        templateId: i.templateId,
        templateName: i.templateName,
        versionId: i.versionId,
        version: i.version,
        params: { ...i.params },
        tx: q(i.tx, 'rel.tx'),
        ty: q(i.ty, 'rel.ty'),
        local,
        interfaces: i.interfaces.map((f2) => ({ name: f2.name, pointId: f2.pointId, identity: f2.identity, x: q(f2.x, 'rel.iface.x'), y: q(f2.y, 'rel.iface.y') })),
      } as ReleaseInstance;
    }),
    constraints: raw.constraints.map(di),
  };
}

export interface AssemblyLoadResult {
  doc: AssemblyDoc;
  issues: string[];
}

export function deserializeAssembly(raw: unknown): AssemblyLoadResult {
  if (!raw || typeof raw !== 'object') throw new Error('装配文件不是对象');
  const project = raw as SerializedAssembly;
  if (project.format !== ASSEMBLY_FORMAT) throw new Error('不是本应用的装配工程文件');
  if (typeof project.version !== 'number' || project.version > ASSEMBLY_VERSION) {
    throw new Error(`装配工程版本 ${project.version} 高于本程序支持的 ${ASSEMBLY_VERSION}`);
  }
  if (!Array.isArray(project.templates) || !Array.isArray(project.instances) || !Array.isArray(project.constraints)) {
    throw new Error('装配文件缺少模板/实例/约束数组');
  }
  const base = newAssemblyDoc(project.name);
  const doc: AssemblyDoc = {
    ...base,
    id: str(project.id, 'id'),
    name: str(project.name, 'name'),
    createdAt: str(project.createdAt, 'createdAt'),
    updatedAt: str(project.updatedAt, 'updatedAt'),
    templates: project.templates.map(dTemplate),
    instances: project.instances.map((i) => ({
      id: str(i.id, 'instance.id'),
      name: str(i.name, 'instance.name'),
      templateId: str(i.templateId, 'instance.templateId'),
      versionId: str(i.versionId, 'instance.versionId'),
      params: { ...i.params },
      tx: q(i.tx, 'instance.tx'),
      ty: q(i.ty, 'instance.ty'),
    })),
    constraints: project.constraints.map(dConstraint),
    nextInstance: typeof project.nextInstance === 'number' ? project.nextInstance : project.instances.length + 1,
    nextConstraint: typeof project.nextConstraint === 'number' ? project.nextConstraint : project.constraints.length + 1,
    releases: (project.releases ?? []).map((r) => dRelease(r, dConstraint)),
    adoptions: Array.isArray(project.adoptions) ? project.adoptions : [],
  };
  const issues = verifyProvenance(doc).map((i) => `[${i.scope}] ${i.message}`);
  return { doc, issues };
}

/** Structural fingerprint used to detect a stale async solve. */
export function assemblyFingerprint(doc: AssemblyDoc): string {
  const parts: string[] = [doc.updatedAt, doc.instances.length.toString(), doc.constraints.length.toString()];
  for (const i of doc.instances) parts.push(`${i.id}:${i.versionId}:${i.tx.toCanonical()}:${i.ty.toCanonical()}`);
  for (const c of doc.constraints) parts.push(`${c.id}:${c.kind}`);
  return parts.join('|');
}
