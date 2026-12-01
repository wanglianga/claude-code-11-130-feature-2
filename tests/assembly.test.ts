import { describe, expect, it } from 'vitest';
import { f } from '../src/core/fraction';
import {
  instanceVersion,
  publishVersion,
  summaryScope,
  verifyProvenance,
  resolveInterface,
  cloneTemplate,
} from '../src/core/assembly';
import { applyTranslation, solveAssembly, structuralIssues } from '../src/core/assemblySolver';
import { applyAdoption, previewAdoption, setTemplateDimensionDefault } from '../src/core/assemblyOps';
import { buildCabinetAssembly, buildTwoPlateAssembly, freezeRelease, reviseWidth } from '../src/core/assemblyScenarios';
import { exportAssemblySvg, partLocalProjects } from '../src/core/assemblyExport';
import { deserializeAssembly, serializeAssembly } from '../src/core/assemblySerialize';
import { AssemblyDoc } from '../src/core/assembly';

function solved(doc: AssemblyDoc, method: 'global' | 'interface'): AssemblyDoc {
  const res = solveAssembly({ doc, method });
  expect(res.ok).toBe(true);
  const applied = applyTranslation(doc, res.tx, res.ty);
  expect(applied.ok).toBe(true);
  return applied.doc;
}

function originX(doc: AssemblyDoc, instId: string): string {
  const inst = doc.instances.find((i) => i.id === instId)!;
  const version = instanceVersion(doc, inst)!;
  const local = version.summary.local[version.summary.originPointId];
  return local.x.add(inst.tx).toCanonical();
}

describe('two-plate acceptance (width 4 => 5)', () => {
  it('places B origin at 6 (A pinned, B left 2 to the right of A right); both methods agree', () => {
    for (const method of ['global', 'interface'] as const) {
      const doc = solved(buildTwoPlateAssembly('4'), method);
      expect(inst_origin(doc, 'I2')).toBe('6');
      // A interface world coordinates: right = local 4 (x), left = 0.
      const aRight = resolveInterface(doc, { instance: 'I1', iface: '右接口' });
      expect('error' in aRight).toBe(false);
    }
  });

  it('adopting width 5 moves B origin to 7, interface method agrees', () => {
    for (const method of ['global', 'interface'] as const) {
      const base = solved(buildTwoPlateAssembly('4'), method);
      const tpl = base.templates[0];
      const revised = reviseWidth(tpl, '5');
      const pub = publishVersion(revised, { 宽度: f('5'), 高度: f('3') });
      expect(pub.ok).toBe(true);
      const candidate = { ...base, templates: [pub.template] };
      const preview = previewAdoption(candidate, { templateId: tpl.id, versionId: pub.version!.id }, method);
      expect(preview.ok).toBe(true);
      const applied = applyAdoption(candidate, preview);
      expect(applied.ok).toBe(true);
      expect(originX(applied.doc, 'I2')).toBe('7');
      expect(applied.doc.instances.find((i) => i.id === 'I2')!.versionId).toBe(pub.version!.id);
    }
  });

  it('never rewrites the old release snapshot (still 6 after adoption)', () => {
    const base = solved(buildTwoPlateAssembly('4'), 'global');
    const tpl = base.templates[0];
    const pub = publishVersion(reviseWidth(tpl, '5'), { 宽度: f('5'), 高度: f('3') });
    const applied = applyAdoption({ ...base, templates: [pub.template] }, previewAdoption({ ...base, templates: [pub.template] }, { templateId: tpl.id, versionId: pub.version!.id }, 'global')).doc;
    const rel = applied.releases[0];
    const rinst = rel.instances.find((i) => i.id === 'I2')!;
    const origin = rinst.local['A'];
    expect(origin.x.add(rinst.tx).toCanonical()).toBe('6');
    expect(rinst.versionId).toBe('V1');
    expect(originX(applied, 'I2')).toBe('7');
  });

  it('interface method reuses one internal summary across identical instances', () => {
    const doc = buildTwoPlateAssembly('4');
    const g = solveAssembly({ doc, method: 'global' });
    const i = solveAssembly({ doc, method: 'interface' });
    // Global repeats internal equations per instance; interface collapses to distinct summaries.
    expect(g.internalEquationsRepeated).toBeGreaterThan(i.internalEquationsRepeated);
    expect(i.distinctSummaries).toBe(1);
    expect(i.interfaceVariables).toBeGreaterThan(0);
    // Same translations from both methods.
    expect(g.tx.get('I2')!.toCanonical()).toBe(i.tx.get('I2')!.toCanonical());
  });

  it('accepting the new version does not create never-updated partial state on failure', () => {
    // Make adoption infeasible by pinning B as well: A pinned at 0, B pinned
    // at 0, but the gap constraint requires B to the right of A.
    const base = solved(buildTwoPlateAssembly('4'), 'global');
    const conflicting: AssemblyDoc = {
      ...base,
      constraints: [...base.constraints, { kind: 'pin', id: 'BAD', instance: 'I2', tx: f('0'), ty: f('0') }],
    };
    const tpl = conflicting.templates[0];
    const pub = publishVersion(reviseWidth(tpl, '5'), { 宽度: f('5'), 高度: f('3') });
    const preview = previewAdoption({ ...conflicting, templates: [pub.template] }, { templateId: tpl.id, versionId: pub.version!.id }, 'global');
    expect(preview.ok).toBe(false);
    expect(preview.unsatisfiable.map((u) => u.id)).toContain('BAD');
    const applied = applyAdoption(conflicting, preview);
    expect(applied.ok).toBe(false);
    // The document is untouched: both instances keep their versions.
    expect(conflicting.instances.map((i) => i.versionId)).toEqual(['V1', 'V1']);
  });
});

describe('cabinet: ten identical + one different parameter', () => {
  it('shares one summary across 10 identical instances and a second for the differing part', () => {
    const { doc } = buildCabinetAssembly();
    const scope = summaryScope(doc);
    expect(scope.uniqueSummaries).toBe(2);
    expect(scope.instanceRefs).toBe(11);
    expect(scope.reused).toBe(9);
    const sizes = scope.groups.map((g) => g.instances.length).sort((a, b) => b - a);
    expect(sizes).toEqual([10, 1]);
  });

  it('changing an instance interface gap only moves downstream translations, never the template', () => {
    const { doc } = buildCabinetAssembly();
    const solvedDoc = solved(doc, 'interface');
    const edited: AssemblyDoc = {
      ...solvedDoc,
      constraints: solvedDoc.constraints.map((c) =>
        c.id === 'C4' && c.kind === 'horiz' ? { ...c, delta: f('4') } : c,
      ),
    };
    const after = solved(edited, 'interface');
    const moved = after.instances.filter((i) => {
      const before = solvedDoc.instances.find((b) => b.id === i.id)!;
      return !i.tx.eq(before.tx);
    });
    expect(moved.length).toBeGreaterThan(0);
    // No template versions were added; the shape is unchanged.
    expect(after.templates[0].versions.length).toBe(solvedDoc.templates[0].versions.length);
  });

  it('changing the template internal dimension rebuilds summaries for all instances', () => {
    const { doc, templateId } = buildCabinetAssembly();
    const solvedDoc = solved(doc, 'interface');
    const heightCon = solvedDoc.templates[0].params.find((p) => p.name === '高度')!.constraintId;
    const mutated = setTemplateDimensionDefault(solvedDoc.templates[0], heightCon, f('4'));
    expect(mutated.ok).toBe(true);
    // Re-publish for both param sets (identical & divider), then repoint.
    let working = cloneTemplate(mutated.template);
    const pubIdentical = publishVersion(working, { 宽度: f('4'), 高度: f('4') });
    working = pubIdentical.template;
    const pubDivider = publishVersion(working, { 宽度: f('2.5'), 高度: f('4') });
    working = pubDivider.template;
    const next: AssemblyDoc = {
      ...solvedDoc,
      templates: [working],
      instances: solvedDoc.instances.map((inst) => ({
        ...inst,
        versionId: inst.params['宽度'] === '2.5' ? pubDivider.version!.id : pubIdentical.version!.id,
        params: { ...inst.params, 高度: '4' },
      })),
    };
    const res = solveAssembly({ doc: next, method: 'interface' });
    expect(res.ok).toBe(true);
    // Every instance now references a freshly rebuilt summary.
    const baseline = new Map(solvedDoc.instances.map((i) => [i.id, i.versionId]));
    expect(summaryScope(next, baseline).rebuilt.length).toBe(next.instances.length);
    expect(summaryScope(next).uniqueSummaries).toBe(2);
    void templateId;
  });
});

describe('located errors', () => {
  it('distinguishes missing interface, instance conflict, and unsolvable template', () => {
    const resolved = solved(buildTwoPlateAssembly('4'), 'global');
    const missing: AssemblyDoc = {
      ...resolved,
      constraints: [
        ...resolved.constraints,
        { kind: 'sameX', id: 'M', a: { instance: 'I1', iface: '不存在' }, b: { instance: 'I2', iface: '左接口' } },
      ],
    };
    const rMissing = solveAssembly({ doc: missing, method: 'global' });
    expect(rMissing.ok).toBe(false);
    expect(rMissing.issues.some((i) => i.scope === 'missing-interface')).toBe(true);

    const conflict: AssemblyDoc = {
      ...resolved,
      constraints: [...resolved.constraints, { kind: 'pin', id: 'P2', instance: 'I2', tx: f('0'), ty: f('0') }],
    };
    const rConflict = solveAssembly({ doc: conflict, method: 'global' });
    expect(rConflict.ok).toBe(false);
    expect(rConflict.issues.some((i) => i.scope === 'instance-conflict')).toBe(true);
    expect(rConflict.witness).toBeTruthy();
    // The witness localises the exact contradictory pair of pins + gap.
    expect(rConflict.witness!.sort()).toEqual(['horiz:A2', 'pin:A1', 'pin:P2'].sort());

    const tpl = buildTwoPlateAssembly('4').templates[0];
    const overConstrained = cloneTemplate(tpl);
    overConstrained.baseDoc.constraints.push({ kind: 'vert', id: 'X', a: 'A', b: 'D', delta: f('4') });
    const pub = publishVersion(overConstrained, { 宽度: f('4'), 高度: f('3') });
    expect(pub.ok).toBe(false);
    expect(pub.issue!.scope).toBe('template-unsolvable');
  });

  it('flags structural issues (missing template) without half-updating', () => {
    const resolved = solved(buildTwoPlateAssembly('4'), 'global');
    const broken: AssemblyDoc = { ...resolved, instances: resolved.instances.map((i) => (i.id === 'I2' ? { ...i, versionId: 'V999' } : i)) };
    const structural = structuralIssues(broken);
    expect(structural.some((s) => s.scope === 'missing-template')).toBe(true);
    const res = solveAssembly({ doc: broken, method: 'global' });
    expect(res.ok).toBe(false);
    expect(res.tx.size).toBe(0);
    expect(res.ty.size).toBe(0);
  });
});

describe('provenance', () => {
  it('survives serialize -> reopen', () => {
    const solvedDoc = solved(buildCabinetAssembly().doc, 'interface');
    const round = deserializeAssembly(JSON.parse(JSON.stringify(serializeAssembly(solvedDoc))));
    expect(round.issues).toEqual([]);
    expect(round.doc.instances.length).toBe(solvedDoc.instances.length);
    expect(verifyProvenance(round.doc)).toEqual([]);
  });

  it('detects an interface identity change after rebind', () => {
    const doc = solved(buildTwoPlateAssembly('4'), 'global');
    const tpl = doc.templates[0];
    // Rebind 右接口 from B to C on the template while old versions bind B.
    tpl.interfaces = tpl.interfaces.map((i) => (i.name === '右接口' ? { ...i, pointId: 'C' } : i));
    const issues = verifyProvenance(doc);
    expect(issues.some((i) => i.scope === 'identity-change')).toBe(true);
  });

  it('detects a deleted template reference', () => {
    const doc = solved(buildTwoPlateAssembly('4'), 'global');
    const withoutTemplate: AssemblyDoc = { ...doc, templates: [] };
    const issues = verifyProvenance(withoutTemplate);
    expect(issues.some((i) => i.scope === 'missing-template')).toBe(true);
  });
});

describe('assembly SVG export', () => {
  it('labels instance numbers, template versions, interface markers and embeds local parts', () => {
    const doc = solved(buildTwoPlateAssembly('4'), 'global');
    const svg = exportAssemblySvg(doc, { timestamp: '2026-01-01T00:00:00.000Z' });
    expect(svg.startsWith('<?xml')).toBe(true);
    expect(svg).toContain('data-instance="I1"');
    expect(svg).toContain('data-instance="I2"');
    expect(svg).toContain('data-iface="右接口"');
    expect(svg).toContain('V1');
    const meta = /<metadata>([\s\S]*?)<\/metadata>/.exec(svg)!;
    const parsed = JSON.parse(unescapeXml(meta[1]));
    expect(parsed.localProjects.length).toBe(2);
    expect(parsed.assembly.format).toBe('parametric-assembly-project');
    const parts = partLocalProjects(doc);
    expect(parts[0].project.format).toBe('parametric-sketch-project');
  });
});

describe('freeze release immutability', () => {
  it('a later adoption does not touch the stored release', () => {
    const doc = solved(buildTwoPlateAssembly('4'), 'global');
    const withRel = freezeRelease(doc, 'snap', 'global');
    const tpl = withRel.templates[0];
    const pub = publishVersion(reviseWidth(tpl, '5'), { 宽度: f('5'), 高度: f('3') });
    const adopted = applyAdoption({ ...withRel, templates: [pub.template] }, previewAdoption({ ...withRel, templates: [pub.template] }, { templateId: tpl.id, versionId: pub.version!.id }, 'global')).doc;
    expect(adopted.releases.length).toBe(withRel.releases.length);
    expect(adopted.releases[adopted.releases.length - 1].instances.find((i) => i.id === 'I2')!.versionId).toBe('V1');
  });
});

function inst_origin(doc: AssemblyDoc, id: string): string {
  return originX(doc, id);
}

function unescapeXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&apos;/g, "'");
}
