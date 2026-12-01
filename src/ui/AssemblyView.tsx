import { useCallback, useMemo, useRef, useState } from 'react';
import { Frac, f } from '../core/fraction';
import {
  AssemblyConstraint,
  AssemblyDoc,
  AssemblyIssue,
  SolveMethod,
  newAssemblyDoc,
  publishVersion,
  summaryScope,
  verifyProvenance,
  cloneAssembly,
} from '../core/assembly';
import { applyTranslation, solveAssembly } from '../core/assemblySolver';
import {
  AdoptionPreview,
  applyAdoption,
} from '../core/assemblyOps';
import { buildCabinetAssembly, buildTwoPlateAssembly, freezeRelease } from '../core/assemblyScenarios';
import { exportAssemblySvg, partLocalProjects } from '../core/assemblyExport';
import { deserializeAssembly, serializeAssembly } from '../core/assemblySerialize';
import { runAssemblyAcceptance, AssemblyAcceptanceReport } from '../core/assemblyAcceptance';
import {
  AssemblyAcceptancePanel,
  AssemblyCanvas,
  AssemblyStats,
  ConstraintsPanel,
  InstanceDetail,
  InstancesPanel,
  IssuesPanel,
  MethodBar,
  ReleasesPanel,
  TemplatesPanel,
  AdoptionPreviewDialog,
} from './assemblyPanels';

export interface AssemblyViewProps {
  initial: AssemblyDoc | null;
  onDocChange: (doc: AssemblyDoc) => void;
  downloadText: (filename: string, text: string, mime: string) => void;
  safeName: (name: string) => string;
}

function nowMsg(kind: 'info' | 'warn' | 'error' | 'success', text: string) {
  return { kind, text, at: Date.now() };
}

/**
 * Assembly editing shell. Every committed change goes through `commit`, which
 * only ever replaces the whole document (all-or-nothing). Solving never
 * mutates a template's frozen local shape — it only moves translations.
 */
export default function AssemblyView(props: AssemblyViewProps) {
  const [doc, setDoc] = useDocState(props.initial, props.onDocChange);
  const [method, setMethod] = useState<SolveMethod>('global');
  const [selectedInstance, setSelectedInstance] = useState<string | null>(null);
  const [stats, setStats] = useState<AssemblyStats | null>(null);
  const [issues, setIssues] = useState<AssemblyIssue[]>([]);
  const [message, setMessage] = useState<{ kind: string; text: string } | null>(null);
  const [pendingAdopt, setPendingAdopt] = useState<AdoptionPreview | null>(null);
  const [showInterfaces, setShowInterfaces] = useState(true);
  const [acceptance, setAcceptance] = useState<AssemblyAcceptanceReport>(() => runAssemblyAcceptance());
  const [highlight, setHighlight] = useState<string[]>([]);
  const [history, setHistory] = useState<AssemblyDoc[]>([]);
  /**
   * Pending parameter-default edits keyed by `${templateId}/${paramName}`:
   * the previous default value is kept so publishing can migrate instances
   * that used the old default onto the new one without touching parts that
   * deliberately use a different value.
   */
  const [paramEdits, setParamEdits] = useState<Record<string, { previous: string; next: string }>>({});
  const paramEditsRef = useRef(paramEdits);
  paramEditsRef.current = paramEdits;
  const docRef = useRef(doc);
  docRef.current = doc;

  const provenance = useMemo(() => verifyProvenance(doc), [doc]);
  const scope = useMemo(() => summaryScope(doc), [doc]);
  const selected = selectedInstance ? doc.instances.find((i) => i.id === selectedInstance) ?? null : null;

  const commit = useCallback(
    (next: AssemblyDoc, note?: string) => {
      if (next === docRef.current) return;
      setHistory((h) => [...h.slice(-19), docRef.current]);
      setDoc(next);
      if (note) setMessage(nowMsg('success', note));
    },
    [setDoc],
  );

  const undo = useCallback(() => {
    setHistory((h) => {
      if (h.length === 0) {
        setMessage(nowMsg('info', '没有可撤销的操作'));
        return h;
      }
      const prev = h[h.length - 1];
      setDoc(prev);
      setMessage(nowMsg('info', '已撤销上一步装配操作'));
      return h.slice(0, -1);
    });
  }, [setDoc]);

  const solve = useCallback(
    (target: AssemblyDoc, m: SolveMethod, commitResult: boolean, note?: string) => {
      const solved = solveAssembly({ doc: target, method: m });
      setIssues(solved.issues);
      const newStats: AssemblyStats = {
        method: m,
        variables: solved.variables,
        equations: solved.equations,
        internalEquations: solved.internalEquationsRepeated,
        distinctSummaries: solved.distinctSummaries,
        interfaceVariables: solved.interfaceVariables,
        moved: solved.moved.length,
      };
      setStats(newStats);
      if (!solved.ok) {
        setMessage(nowMsg('error', `${m === 'global' ? '全局' : '接口'}法求解失败：实例之间平移矛盾或模板无解，未更新任何实例`));
        setHighlight(solved.issues.flatMap((i) => i.subject.split(',').filter(Boolean)));
        return { ok: false, doc: target };
      }
      const applied = applyTranslation(target, solved.tx, solved.ty);
      if (!applied.ok) {
        setMessage(nowMsg('error', `应用失败（缺平移的实例：${applied.missing.join(', ')}），未更新任何实例`));
        return { ok: false, doc: target };
      }
      setHighlight([]);
      if (commitResult) commit(applied.doc, note ?? `已用${m === 'global' ? '全局' : '接口'}法求解并提交：移动 ${solved.moved.length} 件`);
      else if (note) setMessage(nowMsg('success', note));
      return { ok: true, doc: applied.doc };
    },
    [commit],
  );

  const runSolve = useCallback(() => solve(docRef.current, method, true), [method, solve]);

  // --- template editing ---
  const editParamDefault = useCallback(
    (templateId: string, paramName: string, valueText: string) => {
      let value: Frac;
      try {
        value = f(valueText);
      } catch {
        setMessage(nowMsg('error', `参数「${paramName}」值「${valueText}」不是合法有理数`));
        return;
      }
      const next = cloneAssembly(docRef.current);
      const tpl = next.templates.find((t) => t.id === templateId);
      if (!tpl) return;
      const decl = tpl.params.find((p) => p.name === paramName);
      if (!decl) return;
      const con = tpl.baseDoc.constraints.find((c) => c.id === decl.constraintId);
      if (!con || (con.kind !== 'horiz' && con.kind !== 'vert')) return;
      const previous = con.delta.toCanonical();
      if (con.delta.eq(value)) return;
      tpl.baseDoc.constraints = tpl.baseDoc.constraints.map((c) => (c.id === decl.constraintId ? { ...c, delta: value } : c));
      setParamEdits((prev) => ({
        ...prev,
        [`${templateId}/${paramName}`]: { previous: prev[`${templateId}/${paramName}`]?.previous ?? previous, next: value.toCanonical() },
      }));
      setDoc({ ...next, updatedAt: new Date().toISOString() });
      setMessage(nowMsg('info', `已把模板「${tpl.name}」参数「${paramName}」默认改为 ${value.toCanonical()}；点“发布新版本并采用”后生效`));
    },
    [setDoc],
  );

  const publishAndAdopt = useCallback(
    (templateId: string) => {
      const base = docRef.current;
      const template = base.templates.find((t) => t.id === templateId);
      if (!template) return;
      // edited defaults keyed by paramName -> {previous, next}
      const editedDefaults = new Map<string, { previous: string; next: string }>();
      for (const decl of template.params) {
        const e = paramEditsRef.current[`${templateId}/${decl.name}`];
        if (e) editedDefaults.set(decl.name, e);
      }
      const paramSets = collectParamSets(base, templateId).map((params) => migrateDefaults(params, editedDefaults));
      let working = cloneAssembly(base);
      let tplTemplate = working.templates.find((t) => t.id === templateId)!;
      const published: Array<{ versionId: string; key: string; params: Record<string, string> }> = [];
      for (const params of paramSets) {
        const res = publishVersion(tplTemplate, params);
        if (!res.ok || !res.version) {
          setMessage(nowMsg('error', res.issue?.message ?? '发布失败：模板在某些参数下无解'));
          setIssues(res.issue ? [res.issue] : []);
          return;
        }
        tplTemplate = res.template;
        const strings: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.version.params)) strings[k] = v.toCanonical();
        published.push({ versionId: res.version.id, key: paramsKeyOf(res.version.params), params: strings });
      }
      working.templates = working.templates.map((t) => (t.id === templateId ? tplTemplate : t));
      // Repoint instances to the version matching their (migrated) params.
      working.instances = working.instances.map((inst) => {
        if (inst.templateId !== templateId) return inst;
        const migrated = migrateDefaultsStrings(inst.params, editedDefaults);
        const match = published.find((p) => p.key === paramsKeyOf(parseParams(migrated)));
        return match ? { ...inst, versionId: match.versionId, params: match.params } : inst;
      });
      setParamEdits({});
      // Evaluate the already-repointed working doc for whole-batch feasibility.
      const solved = solveAssembly({ doc: working, method });
      setIssues(solved.issues);
      const p: AdoptionPreview = solved.ok
        ? buildBatchPreview(base, working, solved, published, templateId, method)
        : {
            ok: false,
            templateId,
            versionId: published[published.length - 1]?.versionId ?? '',
            affected: working.instances.filter((i) => i.templateId === templateId).map((i) => i.id),
            movements: [],
            unsatisfiable: unsatisfiableFrom(docRef.current, solved),
            issues: solved.issues,
            summariesBefore: summaryScope(base).uniqueSummaries,
            summariesAfter: summaryScope(working).uniqueSummaries,
            rebuiltInstances: [],
            candidate: working,
          };
      setPendingAdopt(p);
    },
    [method],
  );

  const confirmAdopt = useCallback(() => {
    if (!pendingAdopt) return;
    if (!pendingAdopt.ok) {
      setMessage(nowMsg('error', '预览不满足，已取消采用（没有半更新任何实例）'));
      setPendingAdopt(null);
      return;
    }
    const applied = applyAdoption(docRef.current, pendingAdopt);
    if (!applied.ok) {
      setMessage(nowMsg('error', '采用失败：整套不可行，未更新任何实例'));
      setIssues(applied.issues);
      setPendingAdopt(null);
      return;
    }
    commit(applied.doc, `已采用新模板版本：更新 ${pendingAdopt.affected.length} 件实例，摘要 ${pendingAdopt.summariesBefore}→${pendingAdopt.summariesAfter}`);
    setPendingAdopt(null);
  }, [commit, pendingAdopt]);

  const rebindInterface = useCallback(
    (templateId: string, ifaceName: string, pointId: string) => {
      const next = cloneAssembly(docRef.current);
      const tpl = next.templates.find((t) => t.id === templateId);
      if (!tpl) return;
      if (!tpl.baseDoc.points.some((p) => p.id === pointId)) {
        setMessage(nowMsg('error', `点 ${pointId || '（空）'} 不存在，无法改绑接口`));
        return;
      }
      tpl.interfaces = tpl.interfaces.map((i) => (i.name === ifaceName ? { ...i, pointId } : i));
      setDoc({ ...next, updatedAt: new Date().toISOString() });
      setMessage(nowMsg('warn', `接口「${ifaceName}」已改指 ${pointId}；已有版本的接口身份将不一致，来源校验会标出`));
    },
    [setDoc],
  );

  const deleteTemplate = useCallback(
    (templateId: string) => {
      const next = cloneAssembly(docRef.current);
      const inUse = next.instances.some((i) => i.templateId === templateId);
      if (inUse) {
        setMessage(nowMsg('error', '模板仍被实例引用，删除会导致来源失效'));
        return;
      }
      next.templates = next.templates.filter((t) => t.id !== templateId);
      commit({ ...next, updatedAt: new Date().toISOString() }, `已删除模板 ${templateId}`);
    },
    [commit],
  );

  // --- constraints ---
  const editDelta = useCallback(
    (id: string, valueText: string) => {
      let value: Frac;
      try {
        value = f(valueText);
      } catch {
        setMessage(nowMsg('error', `间距值「${valueText}」不是合法有理数`));
        return;
      }
      const cur = docRef.current;
      const con = cur.constraints.find((c) => c.id === id);
      if (!con || con.kind !== 'horiz' && con.kind !== 'vert') return;
      if (con.delta.eq(value)) return;
      const next = {
        ...cloneAssembly(cur),
        constraints: cur.constraints.map((c) => (c.id === id && (c.kind === 'horiz' || c.kind === 'vert') ? { ...c, delta: value } : c)),
        updatedAt: new Date().toISOString(),
      };
      // Re-solve after the spacing change (instance variables only).
      const res = solve(next, method, false, `已把装配约束 ${id} 间距改为 ${value.toCanonical()}，仅平移量可能改变`);
      if (res.ok) commit(res.doc, `改装配间距 ${id} = ${value.toCanonical()}（移动 ${stats?.moved ?? '?'} 件）`);
    },
    [commit, method, solve, stats?.moved],
  );

  const addConstraint = useCallback(
    (c: AssemblyConstraint) => {
      const cur = docRef.current;
      const next = {
        ...cloneAssembly(cur),
        constraints: [...cur.constraints, { ...c, id: `A${cur.nextConstraint}` } as AssemblyConstraint],
        nextConstraint: cur.nextConstraint + 1,
        updatedAt: new Date().toISOString(),
      };
      const res = solve(next, method, false);
      if (!res.ok) {
        setMessage(nowMsg('error', '新增约束与装配矛盾，整次编辑已撤销'));
        return;
      }
      commit(res.doc, `新增装配约束 ${c.kind}`);
    },
    [commit, method, solve],
  );

  const deleteConstraint = useCallback(
    (id: string) => {
      const cur = docRef.current;
      const next = {
        ...cloneAssembly(cur),
        constraints: cur.constraints.filter((c) => c.id !== id),
        updatedAt: new Date().toISOString(),
      };
      const res = solve(next, method, false);
      commit(res.ok ? res.doc : next, `删除装配约束 ${id}`);
    },
    [commit, method, solve],
  );

  // --- releases ---
  const freeze = useCallback(() => {
    const frozen = freezeRelease(docRef.current, `发布稿-${docRef.current.releases.length + 1}`, method);
    commit(frozen, '已冻结当前装配为发布稿（不可变快照）');
  }, [commit, method]);

  const compareRelease = useCallback(
    (releaseIndex: number) => {
      const cur = docRef.current;
      const rel = cur.releases[releaseIndex];
      if (!rel || cur.instances.length === 0) return;
      // Choose the instance that differs most from the release snapshot (often
      // the one that moved when the template version changed).
      let best = cur.instances[0].id;
      let bestDelta = -1;
      for (const rinst of rel.instances) {
        const relOrigin = rinst.local['A'];
        const inst = cur.instances.find((i) => i.id === rinst.id);
        if (!relOrigin || !inst) continue;
        const relX = relOrigin.x.add(rinst.tx);
        const diff = relX.sub(inst.tx).abs();
        const d = Number(diff.n) / Number(diff.d);
        if (d > bestDelta) {
          bestDelta = d;
          best = rinst.id;
        }
      }
      const rinst = rel.instances.find((i) => i.id === best);
      const relOrigin = rinst?.local['A'];
      const relPos = rinst && relOrigin ? `(${relOrigin.x.add(rinst.tx).toCanonical()}, ${relOrigin.y.add(rinst.ty).toCanonical()})` : '?';
      const curOrigin = originX(cur, best);
      const curInst = cur.instances.find((i) => i.id === best);
      setMessage(
        nowMsg(
          'info',
          `发布稿 ${rel.label} 中 ${best} 原点 ${relPos}（版本 ${rinst?.versionId}）；当前 ${curOrigin}（版本 ${curInst?.versionId}）。发布稿未被改写。`,
        ),
      );
    },
    [],
  );

  // --- demos / io ---
  const loadDemo = useCallback(
    (kind: 'plates' | 'cabinet') => {
      if (kind === 'plates') {
        const d = buildTwoPlateAssembly('4');
        setDoc(d);
        setHistory([]);
        setMessage(nowMsg('success', '已载入双板装配（宽 4 ⇒ B 原点 6）'));
        setSelectedInstance('I2');
      } else {
        const d = buildCabinetAssembly().doc;
        const solved = solveAssembly({ doc: d, method });
        const finalDoc = solved.ok ? applyTranslation(d, solved.tx, solved.ty).doc : d;
        setDoc(finalDoc);
        setHistory([]);
        setMessage(nowMsg('success', '已载入柜架示例（10 件相同 + 1 件不同参数）'));
        setSelectedInstance(null);
      }
    },
    [method, setDoc],
  );

  const newEmpty = useCallback(() => {
    setDoc(newAssemblyDoc('装配视图'));
    setHistory([]);
    setMessage(nowMsg('info', '已新建空白装配'));
  }, [setDoc]);

  const exportSvg = useCallback(() => {
    const svg = exportAssemblySvg(docRef.current, { title: docRef.current.name });
    props.downloadText(`${props.safeName(docRef.current.name)}.assembly.svg`, svg, 'image/svg+xml');
    setMessage(nowMsg('success', '已导出装配 SVG（含实例编号、模板版本、接口标记与各件局部工程）'));
  }, [props]);

  const exportJson = useCallback(() => {
    const text = JSON.stringify(serializeAssembly(docRef.current), null, 2);
    props.downloadText(`${props.safeName(docRef.current.name)}.assembly.json`, text, 'application/json');
    setMessage(nowMsg('success', '已导出装配工程 JSON（内嵌各件局部工程）'));
  }, [props]);

  const exportLocal = useCallback(() => {
    const parts = partLocalProjects(docRef.current);
    const text = JSON.stringify({ format: 'parametric-assembly-local-parts', parts }, null, 2);
    props.downloadText(`${props.safeName(docRef.current.name)}.parts.json`, text, 'application/json');
    setMessage(nowMsg('success', `已导出各件局部工程（${parts.length} 件）`));
  }, [props]);

  const importFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const res = deserializeAssembly(parsed);
        setDoc(res.doc);
        setHistory([]);
        if (res.issues.length) {
          setIssues([]);
          setMessage(nowMsg('warn', `已导入装配，但来源校验发现 ${res.issues.length} 项：${res.issues.join('；')}`));
        } else {
          setMessage(nowMsg('success', '已导入装配工程，来源校验通过'));
        }
      } catch (err) {
        setMessage(nowMsg('error', `导入失败：${(err as Error).message}`));
      }
    },
    [setDoc],
  );

  const rebuildAcceptance = useCallback(() => setAcceptance(runAssemblyAcceptance()), []);

  return (
    <div className="assembly-main">
      <div className="assembly-toolbar">
        <div className="toolgroup" role="toolbar" aria-label="装配工具">
          <button onClick={() => loadDemo('plates')}>载入双板装配</button>
          <button onClick={() => loadDemo('cabinet')}>载入柜架（11 件）</button>
          <button onClick={newEmpty}>新建空白</button>
          <div className="divider" />
          <button onClick={undo} disabled={history.length === 0}>撤销</button>
          <button onClick={runSolve}>求解全部</button>
          <button className={showInterfaces ? 'active' : ''} onClick={() => setShowInterfaces((v) => !v)}>
            {showInterfaces ? '隐藏接口' : '显示接口'}
          </button>
        </div>
        <div className="spacer" style={{ flex: 1 }} />
        <div className="row" style={{ gap: 8 }}>
          <button onClick={exportSvg}>导出装配 SVG</button>
          <button onClick={exportJson}>导出装配 JSON</button>
          <button onClick={exportLocal}>导出各件局部工程</button>
          <label className="button-like">
            导入
            <input
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void importFile(file);
                e.target.value = '';
              }}
            />
          </label>
        </div>
      </div>

      <div className="assembly-body">
        <div className="assembly-stage">
          <AssemblyCanvas
            doc={doc}
            selectedInstance={selectedInstance}
            highlightInstances={highlight}
            showInterfaces={showInterfaces}
            onSelectInstance={setSelectedInstance}
          />
          <div className="statusbar">
            <span className="pill">实例 <strong>{doc.instances.length}</strong></span>
            <span className="pill">装配约束 <strong>{doc.constraints.length}</strong></span>
            <span className="pill">摘要 <strong>{scope.uniqueSummaries}</strong>（复用 {scope.reused}/{scope.instanceRefs}）</span>
            <span className="pill">方法 <strong>{method === 'global' ? '全局' : '接口'}</strong></span>
            {provenance.length > 0 && <span className="pill" style={{ color: '#b91c1c' }}>来源问题 {provenance.length}</span>}
          </div>
          {message && <div className={`banner ${message.kind}`} style={{ position: 'static' }}>{message.text}</div>}
        </div>

        <aside className="assembly-side">
          <MethodBar method={method} onMethod={setMethod} onSolve={runSolve} solving={false} lastStats={stats} />
          {selected && <InstanceDetail doc={doc} instance={selected} />}
          <TemplatesPanel
            doc={doc}
            onEditParam={editParamDefault}
            onPublishAndAdopt={publishAndAdopt}
            onRebindInterface={rebindInterface}
            onDeleteTemplate={deleteTemplate}
          />
          <InstancesPanel doc={doc} selectedInstance={selectedInstance} onSelectInstance={setSelectedInstance} />
          <ConstraintsPanel doc={doc} onEditDelta={editDelta} onDelete={deleteConstraint} onAdd={addConstraint} />
          <ReleasesPanel doc={doc} onFreeze={freeze} onCompare={compareRelease} />
          <IssuesPanel issues={issues} provenance={provenance} />
          <AssemblyAcceptancePanel report={acceptance} onRefresh={rebuildAcceptance} />
        </aside>
      </div>

      {pendingAdopt && (
        <AdoptionPreviewDialog
          preview={pendingAdopt}
          instanceName={(id) => doc.instances.find((i) => i.id === id)?.name ?? id}
          onCancel={() => setPendingAdopt(null)}
          onConfirm={confirmAdopt}
        />
      )}
    </div>
  );
}

function useDocState(initial: AssemblyDoc | null, onChange: (doc: AssemblyDoc) => void) {
  const [doc, setDocState] = useState<AssemblyDoc>(() => initial ?? buildTwoPlateAssembly('4'));
  const last = useRef(doc);
  const setDoc = useCallback(
    (next: AssemblyDoc) => {
      last.current = next;
      setDocState(next);
      onChange(next);
    },
    [onChange],
  );
  return [doc, setDoc] as const;
}

// --- helpers -------------------------------------------------------------

function originX(doc: AssemblyDoc, instId: string): string {
  const inst = doc.instances.find((i) => i.id === instId);
  if (!inst) return '?';
  const version = doc.templates.find((t) => t.id === inst.templateId)?.versions.find((v) => v.id === inst.versionId);
  if (!version) return '?';
  const local = version.summary.local[version.summary.originPointId];
  return local ? local.x.add(inst.tx).toCanonical() : '?';
}

function collectParamSets(doc: AssemblyDoc, templateId: string): Array<Record<string, Frac>> {
  const seen = new Set<string>();
  const out: Array<Record<string, Frac>> = [];
  for (const inst of doc.instances) {
    if (inst.templateId !== templateId) continue;
    const version = doc.templates.find((t) => t.id === templateId)?.versions.find((v) => v.id === inst.versionId);
    if (!version) continue;
    const key = paramsKeyOf(version.params);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(version.params);
  }
  return out;
}

/** Canonical string key for a set of Frac params (sorted by name). */
function paramsKeyOf(params: Record<string, Frac>): string {
  const entries = Object.entries(params).sort(([a], [b]) => (a < b ? -1 : 1));
  return entries.map(([k, v]) => `${k}=${v.toCanonical()}`).join('&');
}

function parseParams(params: Record<string, string>): Record<string, Frac> {
  const out: Record<string, Frac> = {};
  for (const [k, v] of Object.entries(params)) out[k] = f(v);
  return out;
}

/**
 * Migrate a param set whose values matched the *previous* default of an edited
 * parameter onto the new default. Parts using a deliberately different value
 * are left untouched.
 */
function migrateDefaults(
  params: Record<string, Frac>,
  edits: Map<string, { previous: string; next: string }>,
): Record<string, Frac> {
  const out: Record<string, Frac> = { ...params };
  for (const [name, e] of edits) {
    const cur = out[name];
    if (!cur) continue;
    if (cur.toCanonical() === f(e.previous).toCanonical()) out[name] = f(e.next);
  }
  return out;
}

function migrateDefaultsStrings(
  params: Record<string, string>,
  edits: Map<string, { previous: string; next: string }>,
): Record<string, string> {
  const out: Record<string, string> = { ...params };
  for (const [name, e] of edits) {
    const cur = out[name];
    if (!cur) continue;
    if (f(cur).toCanonical() === f(e.previous).toCanonical()) out[name] = f(e.next).toCanonical();
  }
  return out;
}

function buildBatchPreview(
  base: AssemblyDoc,
  candidate: AssemblyDoc,
  solved: { tx: Map<string, Frac>; ty: Map<string, Frac>; moved: string[] },
  published: Array<{ versionId: string }>,
  templateId: string,
  _method: SolveMethod,
): AdoptionPreview {
  const applied = applyTranslation(candidate, solved.tx, solved.ty);
  const finalDoc = applied.ok ? applied.doc : candidate;
  const affected = base.instances.filter((i) => i.templateId === templateId).map((i) => i.id);
  const movements = affected.map((id) => ({
    instance: id,
    before: originPos(base, id),
    after: originPos(finalDoc, id),
  }));
  const baseline = new Map<string, string>();
  for (const i of base.instances) baseline.set(i.id, i.versionId);
  return {
    ok: true,
    templateId,
    versionId: published[published.length - 1]?.versionId ?? '',
    affected,
    movements,
    unsatisfiable: [],
    issues: [],
    summariesBefore: summaryScope(base).uniqueSummaries,
    summariesAfter: summaryScope(finalDoc).uniqueSummaries,
    rebuiltInstances: summaryScope(finalDoc, baseline).rebuilt,
    candidate: finalDoc,
  };
}

function originPos(doc: AssemblyDoc, instId: string): { x: string; y: string } {
  const inst = doc.instances.find((i) => i.id === instId);
  if (!inst) return { x: '?', y: '?' };
  const version = doc.templates.find((t) => t.id === inst.templateId)?.versions.find((v) => v.id === inst.versionId);
  const local = version?.summary.local[version.summary.originPointId];
  return local ? { x: local.x.add(inst.tx).toCanonical(), y: local.y.add(inst.ty).toCanonical() } : { x: '?', y: '?' };
}

function unsatisfiableFrom(_doc: AssemblyDoc, solved: { issues: AssemblyIssue[] }): AdoptionPreview['unsatisfiable'] {
  const bad = new Set<string>();
  for (const issue of solved.issues) {
    if (issue.scope !== 'instance-conflict') continue;
    for (const id of issue.subject.split(',')) if (id) bad.add(id);
  }
  return [...bad].map((id) => ({ id, label: '实例之间平移矛盾' }));
}
