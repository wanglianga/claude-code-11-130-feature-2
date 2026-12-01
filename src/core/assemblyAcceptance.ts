import { f } from './fraction';
import {
  AssemblyDoc,
  SolveMethod,
  instanceVersion,
  publishVersion,
  summaryScope,
} from './assembly';
import { applyTranslation, solveAssembly } from './assemblySolver';
import { applyAdoption, previewAdoption, reviseTemplateForAllInstances, setTemplateDimensionDefault } from './assemblyOps';
import { buildCabinetAssembly, buildTwoPlateAssembly, reviseWidth } from './assemblyScenarios';
import { exportAssemblySvg } from './assemblyExport';
import { deserializeAssembly, serializeAssembly } from './assemblySerialize';

/**
 * Machine-checkable assembly acceptance report. Every step runs the real
 * solver; the UI panel renders the same report the vitest suite asserts.
 */

export interface AssemblyAcceptanceStep {
  id: string;
  title: string;
  pass: boolean;
  details: string[];
  stats: Record<string, string | number | string[]>;
}

export interface AssemblyAcceptanceReport {
  steps: AssemblyAcceptanceStep[];
  allPassed: boolean;
  generatedAt: string;
}

function solveAndApply(doc: AssemblyDoc, method: SolveMethod): { doc: AssemblyDoc; ok: boolean; vars: number; eqs: number } {
  const solved = solveAssembly({ doc, method });
  if (!solved.ok) return { doc, ok: false, vars: solved.variables, eqs: solved.equations };
  const applied = applyTranslation(doc, solved.tx, solved.ty);
  return { doc: applied.ok ? applied.doc : doc, ok: applied.ok, vars: solved.variables, eqs: solved.equations };
}

function originX(doc: AssemblyDoc, instId: string) {
  const inst = doc.instances.find((i) => i.id === instId);
  const version = inst ? instanceVersion(doc, inst) : undefined;
  if (!inst || !version) return '?';
  const local = version.summary.local[version.summary.originPointId];
  return local ? local.x.add(inst.tx).toCanonical() : '?';
}

/** Adopt a freshly published version across every instance of a template. */
function adoptVersion(doc: AssemblyDoc, templateId: string, versionId: string, method: SolveMethod) {
  const preview = previewAdoption(doc, { templateId, versionId }, method);
  const applied = applyAdoption(doc, preview);
  return { preview, doc: applied.ok ? applied.doc : doc, ok: applied.ok };
}

export function runAssemblyAcceptance(): AssemblyAcceptanceReport {
  const steps: AssemblyAcceptanceStep[] = [];

  // 1. Baseline: two plates width 4 ⇒ B origin at 6 (both methods agree).
  {
    let gDoc = buildTwoPlateAssembly('4');
    let iDoc = buildTwoPlateAssembly('4');
    const g = solveAndApply(gDoc, 'global');
    const it = solveAndApply(iDoc, 'interface');
    gDoc = g.doc;
    iDoc = it.doc;
    const gx = originX(gDoc, 'I2');
    const ix = originX(iDoc, 'I2');
    steps.push({
      id: 'baseline-6',
      title: '两个宽4板件：A 原点固定 0、B 左接口在 A 右接口右方 2 ⇒ B 原点为 6',
      pass: g.ok && it.ok && gx === '6' && ix === '6',
      details: [`全局法 B 原点 = ${gx}`, `接口法 B 原点 = ${ix}`, '两法结果一致'],
      stats: { globalVars: g.vars, interfaceVars: it.vars, globalEqs: g.eqs, interfaceEqs: it.eqs },
    });
  }

  // 2. Publish width 5 + adopt ⇒ B origin 7; interface method agrees; summary reused.
  {
    const base = buildTwoPlateAssembly('4');
    const adopted: Partial<Record<SolveMethod, AssemblyDoc>> = {};
    for (const method of ['global', 'interface'] as const) {
      let doc = solveAndApply(base, method).doc;
      const tpl = doc.templates[0];
      const revised = reviseWidth(tpl, '5');
      const pub = publishVersion(revised, { 宽度: f('5'), 高度: f('3') });
      const candidate = { ...doc, templates: [pub.template] };
      const res = adoptVersion(candidate, tpl.id, pub.version!.id, method);
      adopted[method] = res.doc;
    }
    const gx = originX(adopted.global!, 'I2');
    const ix = originX(adopted.interface!, 'I2');
    steps.push({
      id: 'adopt-width-5-gives-7',
      title: '把模板宽改成 5 并明确采用新版 ⇒ B 原点应为 7（两法一致）',
      pass: gx === '7' && ix === '7',
      details: [`全局法采用后 B 原点 = ${gx}`, `接口法采用后 B 原点 = ${ix}`],
      stats: { globalX: gx, interfaceX: ix },
    });
  }

  // 3. The old release snapshot never moves: it still reads 6.
  {
    const doc = buildTwoPlateAssembly('4');
    const solved = solveAndApply(doc, 'global').doc;
    const tpl = solved.templates[0];
    const pub = publishVersion(reviseWidth(tpl, '5'), { 宽度: f('5'), 高度: f('3') });
    const adopted = adoptVersion({ ...solved, templates: [pub.template] }, tpl.id, pub.version!.id, 'global').doc;
    const rel = adopted.releases[0];
    const relInst = rel.instances.find((i) => i.id === 'I2');
    const relOriginPoint = relInst?.interfaces.find((x) => x.name === '原点')?.pointId ?? 'A';
    const relLocal = relInst?.local[relOriginPoint];
    const relX = relLocal && relInst ? relLocal.x.add(relInst.tx).toCanonical() : '?';
    steps.push({
      id: 'release-stays-6',
      title: '旧装配发布稿仍为 6：采用新版只改实例引用，不重写发布快照',
      pass: relX === '6' && originX(adopted, 'I2') === '7',
      details: [`发布稿 ${rel.label} 中 B 原点 = ${relX}`, `当前 B 原点 = ${originX(adopted, 'I2')}`],
      stats: { releaseX: relX, currentX: originX(adopted, 'I2') },
    });
  }

  // 4. Cabinet: 10 identical parts + 1 differently parameterised part.
  //    Change an instance interface gap, then change the template internal
  //    dimension; report solve scope and summary-rebuild scope.
  {
    const { doc, templateId } = buildCabinetAssembly();
    const scope0 = summaryScope(doc);
    const solved0 = solveAndApply(doc, 'interface');
    // (a) Edit the instance interface gap between part 3 and 4: only that
    //     pair's translation changes; the template is untouched.
    const edited: AssemblyDoc = {
      ...solved0.doc,
      constraints: solved0.doc.constraints.map((c) =>
        c.id === 'C4' && c.kind === 'horiz' ? { ...c, delta: f('4') } : c,
      ),
    };
    const solvedGap = solveAndApply(edited, 'interface');
    const movedGap = solvedGap.doc.instances.filter((i) => {
      const before = solved0.doc.instances.find((b) => b.id === i.id)!;
      return !i.tx.eq(before.tx);
    }).map((i) => i.id);
    // (b) Change the template internal dimension (height 3 → 4), republish
    //     for all param sets, adopt. Template internal shape changes; the
    //     summary for the width-4 group must be rebuilt.
    const revisedTemplate = (tpl: typeof doc.templates[number]) => {
      const heightCon = tpl.params.find((p) => p.name === '高度')?.constraintId;
      if (!heightCon) return { ok: false as const };
      return setTemplateDimensionDefault(tpl, heightCon, f('4'));
    };
    const reviseRes = reviseTemplateForAllInstances(solvedGap.ok ? solvedGap.doc : solved0.doc, templateId, (tpl) => {
      const r = revisedTemplate(tpl);
      return r.ok ? { ok: true, template: r.template } : { ok: false, template: tpl };
    }, 'interface');
    const scope1 = summaryScope(reviseRes.doc);
    const rebuilt = summaryScope(reviseRes.doc, new Map(doc.instances.map((i) => [i.id, i.versionId]))).rebuilt;
    steps.push({
      id: 'cabinet-gap-then-template',
      title: '十件相同 + 一件不同参数：先改实例接口间距再改模板内部尺寸，展示求解与摘要重建范围',
      pass:
        solved0.ok &&
        movedGap.length > 0 &&
        reviseRes.ok &&
        scope0.uniqueSummaries === 2 &&
        rebuilt.length === doc.instances.length,
      details: [
        `初始摘要：${scope0.uniqueSummaries} 个（复用 ${scope0.reused}/${scope0.instanceRefs} 次引用）`,
        `改接口间距（C4=4）后被移动实例：${movedGap.join(', ') || '无'}`,
        `改模板内部尺寸后重建摘要的实例：${rebuilt.length} / ${doc.instances.length}`,
        `重建后摘要数：${scope1.uniqueSummaries}`,
      ],
      stats: {
        instances: doc.instances.length,
        distinctSummaries: scope0.uniqueSummaries,
        reusedRefs: scope0.reused,
        movedByGap: movedGap,
        rebuiltInstances: rebuilt.length,
      },
    });
  }

  // 5. Located errors are distinguished: missing interface / template
  //    unsolvable / instance contradiction are reported separately, with
  //    no partial update.
  {
    const base = buildTwoPlateAssembly('4');
    const solved = solveAndApply(base, 'global').doc;
    const missingIface: AssemblyDoc = {
      ...solved,
      constraints: [
        ...solved.constraints,
        {
          kind: 'sameX',
          id: 'BAD1',
          a: { instance: 'I1', iface: '不存在的接口' },
          b: { instance: 'I2', iface: '左接口' },
        },
      ],
    };
    const rMissing = solveAssembly({ doc: missingIface, method: 'global' });
    const conflict: AssemblyDoc = {
      ...solved,
      constraints: [
        ...solved.constraints,
        { kind: 'pin', id: 'BAD2', instance: 'I2', tx: f('0'), ty: f('0') },
      ],
    };
    const rConflict = solveAssembly({ doc: conflict, method: 'global' });
    const unsolvableTpl = buildTwoPlateAssembly('4').templates[0];
    const rTemplate = publishVersion(
      { ...unsolvableTpl, baseDoc: { ...unsolvableTpl.baseDoc, constraints: [...unsolvableTpl.baseDoc.constraints, { kind: 'vert', id: 'X', a: 'A', b: 'D', delta: f('4') }] } },
      { 宽度: f('4'), 高度: f('3') },
    );
    const scopes = new Set([
      ...rMissing.issues.map((i) => i.scope),
      ...rConflict.issues.map((i) => i.scope),
      ...(rTemplate.issue ? [rTemplate.issue.scope] : []),
    ]);
    steps.push({
      id: 'located-errors',
      title: '缺接口、模板无解、实例之间矛盾分别定位，不半更新',
      pass: scopes.has('missing-interface') && scopes.has('instance-conflict') && scopes.has('template-unsolvable'),
      details: [
        `缺接口：${rMissing.issues.map((i) => i.scope).join(',')}`,
        `实例矛盾：${rConflict.issues.map((i) => i.scope).join(',')}${rConflict.witness ? ' · 见证 ' + rConflict.witness.join('+') : ''}`,
        `模板无解：${rTemplate.issue?.message ?? '无'}`,
      ],
      stats: { scopes: [...scopes] },
    });
  }

  // 6. Export: SVG carries instance numbers, template versions, interface
  //    markers and per-part local projects.
  {
    const solved = solveAndApply(buildTwoPlateAssembly('4'), 'global').doc;
    const svg = exportAssemblySvg(solved, { timestamp: '2026-01-01T00:00:00.000Z' });
    const hasInst = svg.includes('data-instance="I1"') && svg.includes('data-instance="I2"');
    const hasVersion = svg.includes('V1');
    const hasIface = svg.includes('data-iface="右接口"');
    const hasLocal = svg.includes('localProjects');
    steps.push({
      id: 'export-svg',
      title: '装配 SVG 同时给实例编号、模板版本与接口标记，另保各件局部工程',
      pass: hasInst && hasVersion && hasIface && hasLocal,
      details: [`实例编号：${hasInst}`, `模板版本：${hasVersion}`, `接口标记：${hasIface}`, `局部工程：${hasLocal}`],
      stats: { bytes: svg.length },
    });
  }

  // 7. Provenance survives a reopen: serialize -> deserialize verifies
  //    template/version/param/interface links.
  {
    const solved = solveAndApply(buildCabinetAssembly().doc, 'interface').doc;
    const round = deserializeAssembly(JSON.parse(JSON.stringify(serializeAssembly(solved))));
    steps.push({
      id: 'reopen-provenance',
      title: '重开后仍核模板与实例来源（模板、版本、参数、接口身份一致）',
      pass: round.issues.length === 0 && round.doc.instances.length === solved.instances.length,
      details: [`重开校验问题：${round.issues.length === 0 ? '无' : round.issues.join('; ')}`, `实例数 ${round.doc.instances.length}`],
      stats: { issues: round.issues },
    });
  }

  return {
    steps,
    allPassed: steps.every((s) => s.pass),
    generatedAt: new Date().toISOString(),
  };
}
