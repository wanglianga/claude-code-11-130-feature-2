import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import Canvas from './ui/Canvas';
import AssemblyView from './ui/AssemblyView';
import { AcceptancePanel, DocumentPanel, GeometryPanel, ProjectsPanel } from './ui/panels';
import { DimensionHint, Inspector, SolvePanel, Toolbar } from './ui/shell';
import type { DimKind, Tool } from './ui/shell';
import { ConstraintDialog, DeletePreviewDialog, ImportErrorDialog, WitnessBox } from './ui/dialogs';
import { actionCreators, initialState, reducer, renderDoc } from './app/reducer';
import { Frac, f } from './core/fraction';
import { varKey } from './core/constraints';
import {
  ConstraintDraft,
  SketchDoc,
  deletionPreview,
  pointName,
} from './core/model';
import { analyzeFreedom, solveDocument, solveDrag, validateDocument, WitnessDetail } from './core/solver';
import { Camera, DEFAULT_CAMERA, fitCamera, toScreen } from './core/projection';
import { buildRectangleDoc, buildTwoRectangleDoc, withEqualWidthBridge } from './core/scenarios';
import { exportSketchSvg } from './core/exportSvg';
import { deserializeDoc, serializeDoc } from './core/serialize';
import { runAcceptance } from './core/acceptance';
import { deserializeAssembly, serializeAssembly } from './core/assemblySerialize';
import type { AssemblyDoc } from './core/assembly';
import {
  StaleWriteError,
  StoredProject,
  deleteProject,
  getSessionState,
  listProjects,
  saveProjectCAS,
  setSessionState,
} from './store/db';
import {
  connectPoints,
  placePoint,
  removeConstraintById,
  removePoint,
  removeSegmentById,
  suggestDelta,
  tryAddConstraint,
} from './app/authoring';

function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function sanitizeFilename(name: string): string {
  return name.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60) || 'sketch';
}

function uniqueDocId(): string {
  return `doc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function App() {
  const [mode, setMode] = useState<'sketch' | 'assembly'>('assembly');
  return (
    <div className="app-root">
      <div className="mode-switch">
        <span className="brand-mini">参数草图台</span>
        <button className={mode === 'assembly' ? 'active' : ''} onClick={() => setMode('assembly')}>
          装配视图
        </button>
        <button className={mode === 'sketch' ? 'active' : ''} onClick={() => setMode('sketch')}>
          单件草图
        </button>
      </div>
      {mode === 'assembly' ? <AssemblyMount /> : <SketchView />}
    </div>
  );
}

const ASSEMBLY_STORAGE_KEY = 'parametric-assembly-current';

function AssemblyMount() {
  const [initial] = useState<AssemblyDoc | null>(() => {
    try {
      const raw = localStorage.getItem(ASSEMBLY_STORAGE_KEY);
      if (!raw) return null;
      const parsed = deserializeAssembly(JSON.parse(raw));
      return parsed.doc;
    } catch {
      return null;
    }
  });
  const onDocChange = useCallback((doc: AssemblyDoc) => {
    try {
      localStorage.setItem(ASSEMBLY_STORAGE_KEY, JSON.stringify(serializeAssembly(doc)));
    } catch {
      /* storage is best effort */
    }
  }, []);
  return <AssemblyView initial={initial} onDocChange={onDocChange} downloadText={downloadText} safeName={sanitizeFilename} />;
}

function SketchView() {
  const [state, dispatch] = useReducer(reducer, initialState(buildRectangleDoc()));
  const [camera, setCamera] = useState<Camera>(DEFAULT_CAMERA);
  const [tool, setTool] = useState<Tool>('select');
  const [dimKind, setDimKind] = useState<DimKind>('horiz');
  const [pendingSegmentFrom, setPendingSegmentFrom] = useState<string | null>(null);
  const [dimensionPicks, setDimensionPicks] = useState<string[]>([]);
  const [hoverConstraint, setHoverConstraint] = useState<string | null>(null);
  const [projects, setProjects] = useState<StoredProject[]>([]);
  const [saving, setSaving] = useState(false);
  const [storageNote, setStorageNote] = useState('正在连接 IndexedDB…');
  const [importError, setImportError] = useState<string | null>(null);
  const [acceptance, setAcceptance] = useState(() => runAcceptance());
  const [canvasSize, setCanvasSize] = useState({ width: 960, height: 720 });
  const sizeRef = useRef(canvasSize);
  sizeRef.current = canvasSize;
  const fittedDocId = useRef<string | null>('pending:initial');

  const stateRef = useRef(state);
  stateRef.current = state;
  const cameraRef = useRef(camera);
  cameraRef.current = camera;

  const message = state.message;
  const setMessage = useCallback(
    (kind: 'info' | 'warn' | 'error' | 'success', text: string, witness?: WitnessDetail | null) => {
      dispatch(actionCreators.message(kind, text, witness));
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await listProjects();
        if (cancelled) return;
        setProjects(list);
        setStorageNote('IndexedDB 已连接');
        const session = await getSessionState();
        if (cancelled) return;
        if (session?.activeProjectId) {
          const record = list.find((p) => p.id === session.activeProjectId);
          if (record) {
            const doc = deserializeDoc(record.payload);
            dispatch({ type: 'restore', doc, label: `已恢复上次工程「${doc.name}」`, revision: record.revision });
            fittedDocId.current = doc.id;
            setCamera(fitCamera(doc, sizeRef.current.width, sizeRef.current.height));
          }
        }
        if (session?.camera) setCamera(session.camera);
      } catch (err) {
        setStorageNote(`IndexedDB 不可用：${(err as Error).message}（导出/导入仍可用）`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Fit the view whenever a different document becomes active, using the
  // measured canvas size (re-fit once the canvas has been measured).
  useEffect(() => {
    if (state.doc.points.length === 0) return;
    if (fittedDocId.current === state.doc.id && !fittedDocId.current?.startsWith('pending:')) return;
    fittedDocId.current = state.doc.id;
    setCamera(fitCamera(state.doc, sizeRef.current.width, sizeRef.current.height));
  }, [state.doc]);

  const shownDoc = useMemo(() => renderDoc(state), [state]);
  const freedom = useMemo(() => analyzeFreedom(state.doc), [state.doc]);

  const commit = useCallback(
    (doc: SketchDoc, label: string, highlight: string[] = []) => {
      if (doc === stateRef.current.doc) return;
      dispatch({ type: 'commit', doc, label, highlight });
      dispatch(actionCreators.message('success', label));
    },
    [],
  );

  const refreshProjects = useCallback(async () => {
    try {
      setProjects(await listProjects());
      setStorageNote('IndexedDB 已连接');
    } catch (err) {
      setStorageNote(`IndexedDB 不可用：${(err as Error).message}`);
    }
  }, []);

  const saveCurrent = useCallback(async () => {
    const current = stateRef.current;
    const doc = current.doc;
    if (doc.points.length === 0 && doc.constraints.length === 0) {
      setMessage('info', '空工程不需要保存');
      return;
    }
    setSaving(true);
    try {
      const saved = await saveProjectCAS(
        { id: doc.id, name: doc.name, updatedAt: doc.updatedAt, payload: serializeDoc(doc) },
        current.projectSavedRevision,
      );
      dispatch({ type: 'saved', revision: saved.revision });
      try {
        await setSessionState({ activeProjectId: doc.id, camera: cameraRef.current });
      } catch {
        /* session persistence is best effort */
      }
      await refreshProjects();
      setMessage('success', '工程已保存到 IndexedDB');
    } catch (err) {
      if (err instanceof StaleWriteError) {
        // The compare-and-swap refused a stale write; resync and retry once
        // against the record's current revision.
        const record = (await listProjects().catch(() => [])).find((p) => p.id === doc.id);
        if (record) {
          try {
            const retry = await saveProjectCAS(
              { id: doc.id, name: doc.name, updatedAt: doc.updatedAt, payload: serializeDoc(doc) },
              record.revision,
            );
            dispatch({ type: 'saved', revision: retry.revision });
            await refreshProjects();
            setMessage('warn', '检测到工程版本变化，已按最新版本重新保存');
            return;
          } catch (retryErr) {
            setMessage('error', `保存失败：${(retryErr as Error).message}`);
            return;
          }
        }
      }
      setMessage('error', `保存失败：${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }, [refreshProjects, setMessage]);

  // ---- drag lifecycle ----
  const dragStart = useCallback((pointId: string) => {
    const current = stateRef.current;
    const anchor = new Map<string, Frac>();
    for (const p of current.doc.points) {
      anchor.set(varKey(p.id, 'x'), p.x);
      anchor.set(varKey(p.id, 'y'), p.y);
    }
    dispatch({ type: 'beginDrag', pointId, anchor });
    dispatch(actionCreators.select({ points: [pointId] }));
  }, []);

  /**
   * Drag frames are solved on the next animation frame, so slow frames can
   * arrive out of order. Each frame carries the drag token and document epoch
   * it was requested under; the reducer drops anything whose token/epoch is no
   * longer current.
   */
  const frameSeq = useRef(0);
  const dragMove = useCallback((x: Frac, y: Frac) => {
    const current = stateRef.current;
    if (!current.drag) return;
    const token = current.drag.token;
    const epoch = current.drag.epochAtStart;
    const seq = ++frameSeq.current;
    dispatch({ type: 'dragPointer', token, x, y });
    const run = () => {
      if (frameSeq.current !== seq) return; // superseded by a newer frame
      const latest = stateRef.current;
      if (!latest.drag || latest.drag.token !== token) return; // drag ended/cancelled
      const result = solveDrag({
        doc: latest.drag.startDoc,
        anchor: latest.drag.anchor,
        pointId: latest.drag.pointId,
        targetX: x,
        targetY: y,
      });
      dispatch({ type: 'dragFrame', token, epoch, result });
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  }, []);

  const dragEnd = useCallback(() => {
    const current = stateRef.current;
    const drag = current.drag;
    if (!drag) return;
    // Solve the final pointer target synchronously so the committed frame is
    // the one the user released on, even if an async frame is still queued.
    frameSeq.current += 1;
    const result = solveDrag({
      doc: drag.startDoc,
      anchor: drag.anchor,
      pointId: drag.pointId,
      targetX: drag.pointer.x,
      targetY: drag.pointer.y,
    });
    dispatch({ type: 'dragFrame', token: drag.token, epoch: drag.epochAtStart, result });
    dispatch({ type: 'endDrag', token: drag.token });
  }, []);

  const dragCancel = useCallback(() => {
    dispatch({ type: 'cancelDrag', reason: '已取消本次拖动' });
  }, []);

  /**
   * "Exact drag": same pipeline as a pointer drag but with a rational target.
   * Used to reproduce the acceptance scenario and for precise entry.
   */
  const movePointExact = useCallback(
    (pointId: string, xText: string, yText: string) => {
      let x: Frac;
      let y: Frac;
      try {
        x = f(xText);
        y = f(yText);
      } catch {
        setMessage('error', `目标坐标「${xText}, ${yText}」不是合法有理数`);
        return;
      }
      const current = stateRef.current;
      const anchor = new Map<string, Frac>();
      for (const p of current.doc.points) {
        anchor.set(varKey(p.id, 'x'), p.x);
        anchor.set(varKey(p.id, 'y'), p.y);
      }
      dispatch({ type: 'beginDrag', pointId, anchor });
      const result = solveDrag({ doc: current.doc, anchor, pointId, targetX: x, targetY: y });
      dispatch({ type: 'dragFrame', token: current.dragToken + 1, epoch: current.epoch, result });
      dispatch({ type: 'dragPointer', token: current.dragToken + 1, x, y });
      if (!result.feasible) {
        dispatch({ type: 'cancelDrag', reason: '精确拖动被拒绝：与硬约束不相容，已保留原形' });
        if (result.witness) setMessage('warn', '精确拖动被拒绝：与硬约束不相容，已保留原形', result.witness);
        return;
      }
      dispatch({ type: 'endDrag', token: current.dragToken + 1 });
    },
    [setMessage],
  );

  // ---- authoring ----
  const addDraft = useCallback(
    (draft: ConstraintDraft) => {
      const outcome = tryAddConstraint(stateRef.current.doc, draft);
      if (!outcome.ok) {
        setMessage('error', outcome.errors.join('；'), outcome.witness);
        return;
      }
      commit(outcome.doc, `添加约束 ${outcome.constraintId}`, outcome.constraintId ? [outcome.constraintId] : []);
      setDimensionPicks([]);
    },
    [commit, setMessage],
  );

  const changeDimension = useCallback(
    (id: string, value: string) => {
      let delta: Frac;
      try {
        delta = f(value);
      } catch {
        setMessage('error', `尺寸值「${value}」不是合法有理数`);
        return;
      }
      const doc = stateRef.current.doc;
      const candidate: SketchDoc = {
        ...doc,
        constraints: doc.constraints.map((c) =>
          c.id === id && (c.kind === 'horiz' || c.kind === 'vert') ? { ...c, delta } : c,
        ),
      };
      const check = validateDocument(candidate);
      if (!check.ok) {
        setMessage('error', `改尺寸被拒绝：与其它硬约束矛盾，已保留原值`, check.witness);
        return;
      }
      commit(solveDocument(candidate).doc, `修改尺寸 ${id} = ${delta.toDisplay()}`, [id]);
      dispatch({ type: 'editConstraint', id: null });
    },
    [commit, setMessage],
  );

  const requestDeletePoint = useCallback((pointId: string) => {
    const preview = deletionPreview(stateRef.current.doc, pointId);
    dispatch({
      type: 'previewDelete',
      pointId,
      segmentIds: preview.segments.map((s) => s.id),
      constraintIds: preview.constraints.map((c) => c.id),
    });
  }, []);

  const confirmDeletePoint = useCallback(() => {
    const pending = stateRef.current.pendingDelete;
    if (!pending) return;
    const next = removePoint(stateRef.current.doc, pending.pointId);
    const check = validateDocument(next);
    if (!check.ok) {
      setMessage('error', '删除后剩余约束矛盾，操作已取消', check.witness);
      return;
    }
    commit(solveDocument(next).doc, `删除点 ${pending.pointId} 及其 ${pending.constraintIds.length} 条约束`);
  }, [commit, setMessage]);

  const handleSegmentClick = useCallback(
    (pointId: string) => {
      const current = stateRef.current;
      if (!pendingSegmentFrom) {
        setPendingSegmentFrom(pointId);
        return;
      }
      if (pendingSegmentFrom === pointId) {
        setPendingSegmentFrom(null);
        return;
      }
      const outcome = connectPoints(current.doc, pendingSegmentFrom, pointId);
      if (!outcome.ok) setMessage('error', outcome.error);
      else commit(outcome.doc, `连接 ${pointName(current.doc, pendingSegmentFrom)} → ${pointName(current.doc, pointId)}`);
      setPendingSegmentFrom(null);
    },
    [commit, pendingSegmentFrom, setMessage],
  );

  const dimensionPick = useCallback((pointId: string) => {
    setDimensionPicks((prev) => {
      const needed = dimKind === 'equalDiff' ? 4 : 2;
      if (prev.includes(pointId)) return prev;
      if (prev.length >= needed) return [pointId];
      return [...prev, pointId];
    });
  }, [dimKind]);

  const loadDoc = useCallback((doc: SketchDoc, label: string, revision?: number) => {
    dispatch({ type: 'restore', doc, label, revision });
    fittedDocId.current = doc.id;
    setCamera(fitCamera(doc, sizeRef.current.width, sizeRef.current.height));
    setDimensionPicks([]);
    setPendingSegmentFrom(null);
    setHoverConstraint(null);
  }, []);

  const openProject = useCallback(
    async (id: string) => {
      try {
        const list = await listProjects();
        const record = list.find((p) => p.id === id);
        if (!record) {
          setMessage('error', '工程不存在');
          return;
        }
        const doc = deserializeDoc(record.payload);
        loadDoc(doc, `已打开工程「${doc.name}」`, record.revision);
        setProjects(list);
      } catch (err) {
        setMessage('error', `打开失败：${(err as Error).message}`);
      }
    },
    [loadDoc, setMessage],
  );

  const importFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const doc = deserializeDoc(JSON.parse(text));
        loadDoc(doc, `已导入工程「${doc.name}」`);
      } catch (err) {
        setImportError((err as Error).message);
      }
    },
    [loadDoc],
  );

  const exportSvg = useCallback(() => {
    const svg = exportSketchSvg(stateRef.current.doc, { title: stateRef.current.doc.name });
    downloadText(`${sanitizeFilename(stateRef.current.doc.name)}.svg`, svg, 'image/svg+xml');
    setMessage('success', '已导出 SVG（几何与尺寸来自同一提交状态）');
  }, [setMessage]);

  const exportProject = useCallback(() => {
    const doc = stateRef.current.doc;
    downloadText(`${sanitizeFilename(doc.name)}.sketch.json`, JSON.stringify(serializeDoc(doc), null, 2), 'application/json');
    setMessage('success', '已导出工程 JSON');
  }, [setMessage]);

  const newDoc = useCallback(
    (kind: 'rect' | 'two' | 'bridge' | 'empty') => {
      let doc: SketchDoc;
      if (kind === 'rect') doc = { ...buildRectangleDoc(), id: uniqueDocId(), name: '验收矩形' };
      else if (kind === 'two') doc = { ...buildTwoRectangleDoc(), id: uniqueDocId(), name: '双矩形' };
      else if (kind === 'bridge') doc = { ...withEqualWidthBridge(buildTwoRectangleDoc()), id: uniqueDocId(), name: '双矩形+等差桥' };
      else {
        doc = {
          ...buildRectangleDoc(),
          id: uniqueDocId(),
          name: '空白草图',
          points: [],
          segments: [],
          constraints: [],
          nextPoint: 1,
          nextSegment: 1,
          nextConstraint: 1,
        };
      }
      loadDoc(doc, '已载入示例');
    },
    [loadDoc],
  );

  // keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        dispatch({ type: 'redo' });
        return;
      }
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveCurrent();
        return;
      }
      if (e.key === 'Escape') {
        dispatch(actionCreators.select({ points: [], segments: [], constraints: [] }));
        setDimensionPicks([]);
        setPendingSegmentFrom(null);
        return;
      }
      if (!mod) {
        if (e.key.toLowerCase() === 'v') setTool('select');
        if (e.key.toLowerCase() === 'p') setTool('point');
        if (e.key.toLowerCase() === 'l') setTool('segment');
        if (e.key.toLowerCase() === 'd') setTool('dimension');
        if (e.key === 'Delete' || e.key === 'Backspace') {
          const current = stateRef.current;
          if (current.selection.points.length === 1) requestDeletePoint(current.selection.points[0]);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestDeletePoint, saveCurrent]);

  const doc = state.doc;
  const needed = dimKind === 'equalDiff' ? 4 : dimKind === 'fixed' ? 1 : 2;
  const dialogOpen = dimensionPicks.length >= needed;
  const initialValue = useMemo(() => {
    if (dimensionPicks.length < 2) return '0';
    const axis = dimKind === 'vert' || dimKind === 'sameY' ? 'y' : 'x';
    if (dimKind === 'horiz' || dimKind === 'vert') return suggestDelta(doc, dimensionPicks[0], dimensionPicks[1], axis);
    return '0';
  }, [dimensionPicks, dimKind, doc]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <h1>参数草图台</h1>
          <span className="sub">精确有理数 · 线性硬约束 · 分块求解</span>
        </div>
        <Toolbar
          tool={tool}
          dimKind={dimKind}
          canUndo={state.past.length > 0}
          canRedo={state.future.length > 0}
          dragging={Boolean(state.drag)}
          onTool={setTool}
          onDimKind={setDimKind}
          onUndo={() => dispatch({ type: 'undo' })}
          onRedo={() => dispatch({ type: 'redo' })}
          onClearSelection={() => {
            dispatch(actionCreators.select({ points: [], segments: [], constraints: [] }));
            setDimensionPicks([]);
            setPendingSegmentFrom(null);
          }}
          onFit={() => setCamera(fitCamera(doc, sizeRef.current.width, sizeRef.current.height))}
        />
        <div className="spacer" />
        <div className="row" style={{ gap: 8 }}>
          <button onClick={exportSvg}>导出 SVG</button>
          <button onClick={exportProject}>导出工程</button>
          <button className="primary" onClick={() => void saveCurrent()} disabled={saving}>
            {saving ? '保存中…' : state.dirty ? '保存更改' : '已保存'}
          </button>
        </div>
      </header>

      <div className="main">
        <Canvas
          doc={shownDoc}
          camera={camera}
          tool={tool}
          dimKind={dimKind}
          selectedPoints={state.selection.points}
          selectedSegments={state.selection.segments}
          selectedConstraints={state.selection.constraints}
          highlight={state.highlight}
          hoverConstraint={hoverConstraint}
          drag={
            state.drag
              ? {
                  pointId: state.drag.pointId,
                  pointer: toScreen(camera, state.drag.pointer.x, state.drag.pointer.y),
                  preview: state.drag.preview,
                  blocked: Boolean(state.drag.blocked),
                }
              : null
          }
          pendingSegmentFrom={pendingSegmentFrom}
          dimensionPicks={dimensionPicks}
          onCameraChange={setCamera}
          onResize={(size) => {
            setCanvasSize(size);
            // First real measurement: refit the initial document.
            if (fittedDocId.current?.startsWith('pending:')) {
              fittedDocId.current = state.doc.id;
              setCamera(fitCamera(state.doc, size.width, size.height));
            }
          }}
          callbacks={{
            onAddPoint: (x, y) => {
              const result = placePoint(stateRef.current.doc, x, y);
              commit(result.doc, `新增点 ${result.pointId}`);
              if (tool === 'segment' && pendingSegmentFrom) {
                const outcome = connectPoints(result.doc, pendingSegmentFrom, result.pointId);
                if (outcome.ok) commit(outcome.doc, `连接 ${pendingSegmentFrom} → ${result.pointId}`);
                else setMessage('error', outcome.error);
                setPendingSegmentFrom(null);
              }
            },
            onSelect: (target, additive) => {
              if (target.point) dispatch(actionCreators.select({ points: [target.point] }, additive));
              else if (target.segment) dispatch(actionCreators.select({ segments: [target.segment] }, additive));
            },
            onHoverConstraint: setHoverConstraint,
            onDragStart: dragStart,
            onDragMove: dragMove,
            onDragEnd: dragEnd,
            onDragCancel: dragCancel,
            onSegmentClick: handleSegmentClick,
            onDimensionPick: dimensionPick,
            onBackground: () => {
              dispatch(actionCreators.select({ points: [], segments: [], constraints: [] }));
              setPendingSegmentFrom(null);
            },
            onDeletePoint: requestDeletePoint,
          }}
        />

        <div className="statusbar">
          <span className="pill"><span className="swatch" style={{ background: '#fff', border: '1.5px solid #2563eb' }} />自由坐标</span>
          <span className="pill"><span className="swatch" style={{ background: '#dcfce7', border: '1.5px solid #047857' }} />硬约束确定</span>
          <span className="pill"><span className="swatch" style={{ background: '#ede9fe', border: '1.5px solid #6d28d9' }} />本次拖动条件</span>
          <span className="pill"><span className="swatch" style={{ background: '#ffedd5', border: '1.5px solid #c2410c' }} />选中约束关联</span>
          <span className="pill">自由度 <strong>{freedom.degreesOfFreedom}</strong> · 点 <strong>{doc.points.length}</strong> · 约束 <strong>{doc.constraints.length}</strong></span>
          {state.drag && <span className="pill" style={{ color: '#6d28d9' }}>拖动中（预览未提交）</span>}
        </div>

        <DimensionHint tool={tool} dimKind={dimKind} picks={dimensionPicks} needed={needed} doc={doc} onClear={() => setDimensionPicks([])} />

        {message && (
          <div className={`banner ${message.kind}`} style={{ position: 'static' }}>
            {message.text}
          </div>
        )}
        {message?.witness && <WitnessBox doc={doc} witness={message.witness} />}
      </div>

      <aside className="side">
        <div className="tabs">
          <button className="active">编辑面板</button>
        </div>
        <DocumentPanel
          doc={doc}
          dirty={state.dirty}
          saving={saving}
          revision={state.projectSavedRevision}
          storageNote={storageNote}
          onRename={(name) => commit({ ...doc, name }, `重命名为 ${name}`)}
          onSave={() => void saveCurrent()}
          onExportSvg={exportSvg}
          onExportProject={exportProject}
          onImportProject={(file) => void importFile(file)}
          onDemoRect={() => newDoc('rect')}
          onDemoTwo={() => newDoc('two')}
          onDemoBridged={() => newDoc('bridge')}
          onNewEmpty={() => newDoc('empty')}
        />
        <Inspector
          doc={doc}
          freedom={freedom}
          selection={state.selection}
          onDeletePoint={requestDeletePoint}
          onMovePointExact={movePointExact}
        />
        <SolvePanel
          doc={doc}
          freedom={freedom}
          drag={
            state.drag
              ? { pointId: state.drag.pointId, preview: state.drag.preview, blocked: Boolean(state.drag.blocked) }
              : null
          }
          lastDrag={state.lastDrag}
        />
        <GeometryPanel
          doc={doc}
          freedom={freedom}
          selectedPoints={state.selection.points}
          selectedSegments={state.selection.segments}
          selectedConstraints={state.selection.constraints}
          highlight={state.highlight}
          hoverConstraint={hoverConstraint}
          editingConstraint={state.editingConstraint}
          onSelectPoint={(id, additive) => dispatch(actionCreators.select({ points: [id] }, additive))}
          onSelectSegment={(id, additive) => dispatch(actionCreators.select({ segments: [id] }, additive))}
          onSelectConstraint={(id, additive) =>
            dispatch(actionCreators.select({ constraints: [id] }, additive, undefined, [id]))
          }
          onHoverConstraint={setHoverConstraint}
          onDeletePoint={requestDeletePoint}
          onDeleteConstraint={(id) => {
            const next = removeConstraintById(doc, id);
            const check = validateDocument(next);
            if (!check.ok) {
              setMessage('error', `删除约束 ${id} 会让剩余约束矛盾，操作已取消`, check.witness);
              return;
            }
            commit(solveDocument(next).doc, `删除约束 ${id}`);
          }}
          onDeleteSegment={(id) => commit(removeSegmentById(doc, id), `删除线段 ${id}`)}
          onEditConstraint={(id) => dispatch({ type: 'editConstraint', id })}
          onChangeDimension={changeDimension}
        />
        <ProjectsPanel
          projects={projects}
          activeId={doc.id}
          onOpen={(id) => void openProject(id)}
          onDelete={async (id) => {
            try {
              await deleteProject(id);
              await refreshProjects();
              setMessage('info', '已删除工程');
            } catch (err) {
              setMessage('error', `删除失败：${(err as Error).message}`);
            }
          }}
          onRefresh={() => void refreshProjects()}
        />
        <AcceptancePanel report={acceptance} onRefresh={() => setAcceptance(runAcceptance())} />
      </aside>

      {dialogOpen && (
        <ConstraintDialog
          doc={doc}
          picks={dimensionPicks}
          kind={dimKind}
          initialValue={initialValue}
          onCancel={() => setDimensionPicks([])}
          onConfirm={addDraft}
        />
      )}

      {state.pendingDelete && (
        <DeletePreviewDialog
          doc={doc}
          pointId={state.pendingDelete.pointId}
          segments={state.pendingDelete.segmentIds}
          constraints={state.pendingDelete.constraintIds}
          onCancel={() => dispatch({ type: 'cancelDelete' })}
          onConfirm={confirmDeletePoint}
        />
      )}

      {importError && <ImportErrorDialog message={importError} onClose={() => setImportError(null)} />}

      {state.drag?.blocked && (
        <div className="toast" style={{ background: '#7f1d1d' }}>
          当前指针位置与硬约束不相容：已保持上一可行形状，松手不会提交
        </div>
      )}
    </div>
  );
}
