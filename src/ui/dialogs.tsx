import * as React from 'react';
import { ConstraintDraft, SketchDoc, constraintPoints, describeConstraint, findPoint, pointName } from '../core/model';
import { WitnessDetail } from '../core/solver';
import type { AcceptanceReport } from '../core/acceptance';
import type { StoredProject } from '../store/db';
import { f } from '../core/fraction';

export function Modal(props: { onClose?: () => void; children: React.ReactNode }) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose?.(); }}>
      <div className="modal">{props.children}</div>
    </div>
  );
}

export interface ConstraintDialogProps {
  doc: SketchDoc;
  picks: string[];
  kind: 'horiz' | 'vert' | 'sameX' | 'sameY' | 'equalDiff' | 'fixed';
  initialValue: string;
  onCancel: () => void;
  onConfirm: (draft: ConstraintDraft) => void;
}

/**
 * Confirmation dialog for the "尺寸" tool. It shows exactly which points will
 * be referenced and lets the user choose the value (kept exact as a rational).
 */
export function ConstraintDialog(props: ConstraintDialogProps) {
  const { doc, picks, kind } = props;
  const [value, setValue] = React.useState(props.initialValue);
  const [axis, setAxis] = React.useState<'x' | 'y'>('x');
  const [error, setError] = React.useState<string | null>(null);
  const firstPoint = findPoint(doc, picks[0]);
  const [fixX, setFixX] = React.useState(firstPoint ? firstPoint.x.toCanonical() : '0');
  const [fixY, setFixY] = React.useState(firstPoint ? firstPoint.y.toCanonical() : '0');

  const preview = React.useMemo(() => {
    try {
      return buildDraft(doc, picks, kind, value, axis, { x: fixX, y: fixY });
    } catch (err) {
      return { draft: null, error: (err as Error).message, label: '', currentDelta: '—' };
    }
  }, [doc, picks, kind, value, axis, fixX, fixY]);

  return (
    <Modal onClose={props.onCancel}>
      <header>
        <h3>添加约束</h3>
        <div className="tiny muted">引用点：{picks.map((id) => pointName(doc, id)).join(' → ') || '无'}</div>
      </header>
      <div className="body">
        <div className="row wrap">
          <label className="row tiny">
            类型
            <select value={kind} disabled>
              <option value="horiz">有向水平差</option>
              <option value="vert">有向竖直差</option>
              <option value="sameX">两点同 X</option>
              <option value="sameY">两点同 Y</option>
              <option value="equalDiff">两组有向差相等</option>
              <option value="fixed">固定点坐标</option>
            </select>
          </label>
          {kind === 'equalDiff' && (
            <label className="row tiny">
              坐标轴
              <select value={axis} onChange={(e) => setAxis(e.target.value as 'x' | 'y')}>
                <option value="x">X 坐标差</option>
                <option value="y">Y 坐标差</option>
              </select>
            </label>
          )}
          {(kind === 'horiz' || kind === 'vert') && (
            <label className="row tiny">
              尺寸值
              <input type="text" value={value} onChange={(e) => setValue(e.target.value)} style={{ width: 110 }} />
            </label>
          )}
          {kind === 'fixed' && (
            <>
              <label className="row tiny">
                固定 X
                <input type="text" value={fixX} onChange={(e) => setFixX(e.target.value)} style={{ width: 90 }} />
              </label>
              <label className="row tiny">
                固定 Y
                <input type="text" value={fixY} onChange={(e) => setFixY(e.target.value)} style={{ width: 90 }} />
              </label>
            </>
          )}
        </div>
        <div className="hint-inline">
          {preview.error ? (
            <span style={{ color: '#b91c1c' }}>{preview.error}</span>
          ) : (
            <span className="mono">{preview.label}</span>
          )}
        </div>
        {(kind === 'horiz' || kind === 'vert') && (
          <div className="tiny muted">
            当前两点该轴差为{' '}
            <b className="mono">{preview.error ? '—' : preview.currentDelta}</b>；输入若与其冲突会被直接校验。支持分数如 <span className="kbd">7/3</span>。
          </div>
        )}
        <div className="tiny muted">
          约束是硬约束。若与现有约束矛盾，添加会被整次拒绝并列出不相容集合，不会自动删掉任何尺寸。
        </div>
      </div>
      <footer>
        <button onClick={props.onCancel}>取消</button>
        <button
          className="primary"
          disabled={Boolean(preview.error)}
          onClick={() => {
            if (!preview.draft) {
              setError(preview.error);
              return;
            }
            try {
              props.onConfirm(preview.draft);
            } catch (err) {
              setError((err as Error).message);
            }
          }}
        >
          添加约束
        </button>
      </footer>
      {error && <div style={{ padding: '0 18px 14px', color: '#b91c1c' }}>{error}</div>}
    </Modal>
  );
}

function currentDelta(doc: SketchDoc, a: string, b: string, axis: 'x' | 'y'): string {
  const pa = findPoint(doc, a);
  const pb = findPoint(doc, b);
  if (!pa || !pb) return '—';
  const va = axis === 'x' ? pa.x : pa.y;
  const vb = axis === 'x' ? pb.x : pb.y;
  return vb.sub(va).toDisplay();
}

export function buildDraft(
  doc: SketchDoc,
  picks: string[],
  kind: 'horiz' | 'vert' | 'sameX' | 'sameY' | 'equalDiff' | 'fixed',
  value: string,
  axis: 'x' | 'y',
  fixed: { x: string; y: string } = { x: '0', y: '0' },
): { draft: ConstraintDraft | null; error: string; label: string; currentDelta: string } {
  if (kind === 'fixed') {
    if (picks.length < 1) return { draft: null, error: '请选择一个点', label: '', currentDelta: '—' };
    const px = parseFracSafe(fixed.x);
    const py = parseFracSafe(fixed.y);
    if (!px || !py) return { draft: null, error: '固定坐标必须是合法有理数', label: '', currentDelta: '—' };
    return {
      draft: { kind: 'fixed', point: picks[0], x: px, y: py },
      error: '',
      label: `固定 ${pointName(doc, picks[0])} = (${px.toCanonical()}, ${py.toCanonical()})`,
      currentDelta: '—',
    };
  }
  if (picks.length < 2) return { draft: null, error: '至少选择两个点', label: '', currentDelta: '—' };
  const [a, b, c, d] = picks;
  const label = (): string => {
    switch (kind) {
      case 'horiz':
        return `${pointName(doc, a)}→${pointName(doc, b)} 水平差 = ${value || '?'}`;
      case 'vert':
        return `${pointName(doc, a)}→${pointName(doc, b)} 竖直差 = ${value || '?'}`;
      case 'sameX':
        return `${pointName(doc, a)} 与 ${pointName(doc, b)} 同 X`;
      case 'sameY':
        return `${pointName(doc, a)} 与 ${pointName(doc, b)} 同 Y`;
      case 'equalDiff':
        if (!c || !d) return '等差约束需要 4 个点';
        return `Δ${axis.toUpperCase()}(${pointName(doc, a)},${pointName(doc, b)}) = Δ${axis.toUpperCase()}(${pointName(doc, c)},${pointName(doc, d)})`;
      default:
        return '';
    }
  };
  switch (kind) {
    case 'horiz': {
      const delta = parseFracSafe(value);
      if (!delta) return { draft: null, error: '尺寸值不是合法有理数', label: label(), currentDelta: currentDelta(doc, a, b, 'x') };
      return {
        draft: { kind: 'horiz', a, b, delta },
        error: '',
        label: label(),
        currentDelta: currentDelta(doc, a, b, 'x'),
      };
    }
    case 'vert': {
      const delta = parseFracSafe(value);
      if (!delta) return { draft: null, error: '尺寸值不是合法有理数', label: label(), currentDelta: currentDelta(doc, a, b, 'y') };
      return {
        draft: { kind: 'vert', a, b, delta },
        error: '',
        label: label(),
        currentDelta: currentDelta(doc, a, b, 'y'),
      };
    }
    case 'sameX':
      return { draft: { kind: 'sameX', a, b }, error: '', label: label(), currentDelta: currentDelta(doc, a, b, 'x') };
    case 'sameY':
      return { draft: { kind: 'sameY', a, b }, error: '', label: label(), currentDelta: currentDelta(doc, a, b, 'y') };
    case 'equalDiff':
      if (!c || !d) return { draft: null, error: '等差约束需要依次选择 4 个点', label: label(), currentDelta: '—' };
      return { draft: { kind: 'equalDiff', axis, a, b, c, d }, error: '', label: label(), currentDelta: '—' };
    default:
      return { draft: null, error: '未知类型', label: '', currentDelta: '—' };
  }
}

function parseFracSafe(text: string) {
  try {
    return f(text);
  } catch {
    return null;
  }
}

export interface DeletePreviewProps {
  doc: SketchDoc;
  pointId: string;
  segments: string[];
  constraints: string[];
  onCancel: () => void;
  onConfirm: () => void;
}

/** Confirm dialog: deleting a point always previews the cascaded deletions. */
export function DeletePreviewDialog(props: DeletePreviewProps) {
  const { doc } = props;
  const p = findPoint(doc, props.pointId);
  return (
    <Modal onClose={props.onCancel}>
      <header>
        <h3>删除点 {p ? p.name : props.pointId}</h3>
        <div className="tiny muted">
          该点被 {props.constraints.length} 条约束和 {props.segments.length} 条线段引用。点本身、这些约束与线段会在确认后一起删除。
        </div>
      </header>
      <div className="body">
        {p && (
          <div className="mono tiny">
            坐标 ({p.x.toDisplay()}, {p.y.toDisplay()})
          </div>
        )}
        <div className="preview-list">
          <div className="pl-head">将一并删除的硬约束（{props.constraints.length}）</div>
          <ul>
            {props.constraints.length === 0 && <li className="muted">无</li>}
            {props.constraints.map((id) => {
              const c = doc.constraints.find((cc) => cc.id === id);
              return (
                <li key={id}>
                  <span className="mono" style={{ color: '#1d4ed8' }}>{id}</span>{' '}
                  {c ? describeConstraint(doc, c) : ''}
                </li>
              );
            })}
          </ul>
        </div>
        <div className="preview-list">
          <div className="pl-head">将一并删除的线段（{props.segments.length}）</div>
          <ul>
            {props.segments.length === 0 && <li className="muted">无</li>}
            {props.segments.map((id) => {
              const s = doc.segments.find((ss) => ss.id === id);
              return (
                <li key={id}>
                  <span className="mono">{id}</span> {s ? `${pointName(doc, s.a)} → ${pointName(doc, s.b)}` : ''}
                </li>
              );
            })}
          </ul>
        </div>
        <div className="hint-inline">仅预览：此时尚未修改工程。确认后才一次性更新几何、尺寸与导出快照。</div>
      </div>
      <footer>
        <button onClick={props.onCancel}>取消</button>
        <button className="danger" onClick={props.onConfirm}>
          确认删除
        </button>
      </footer>
    </Modal>
  );
}

export function WitnessBox(props: { doc: SketchDoc; witness: WitnessDetail; title?: string }) {
  return (
    <div className="witness-box">
      <span className="title">{props.title ?? '不相容约束集合（已精确校验）'}</span>
      {props.witness.ids.map((id) => {
        if (id.startsWith('drag:')) {
          const pid = id.slice(5);
          return (
            <div key={id}>
              <span className="badge drag">本次拖动</span> {pointName(props.doc, pid)} = 指针目标
            </div>
          );
        }
        const c = props.doc.constraints.find((cc) => cc.id === id);
        return (
          <div key={id}>
            <span className="badge soft">{id}</span> {c ? describeConstraint(props.doc, c) : id}
          </div>
        );
      })}
    </div>
  );
}

export function AcceptancePanel(props: { report: AcceptanceReport; onRefresh: () => void }) {
  return (
    <div>
      <section className="side-section">
        <h2>
          验收自检
          <button className="small" onClick={props.onRefresh}>重新运行</button>
        </h2>
        <div className="tiny muted" style={{ marginBottom: 8 }}>
          这些检查使用与画布完全相同的求解器，{props.report.allPassed ? '全部通过' : '存在失败项'}。
        </div>
        <div className="stack">
          {props.report.steps.map((step) => (
            <div key={step.id} className={`accept-step ${step.pass ? 'pass' : 'fail'}`}>
              <div className="head">
                <span>{step.pass ? '✓' : '✗'}</span>
                <span>{step.title}</span>
              </div>
              <ul>
                {step.details.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
              <div className="stat-grid">
                {Object.entries(step.stats).map(([k, v]) => (
                  <span className="stat" key={k}>
                    {k}: <b>{Array.isArray(v) ? v.join(',') : v}</b>
                  </span>
                ))}
              </div>
              {step.witness.length > 0 && (
                <div className="tiny mono" style={{ color: '#7f1d1d' }}>witness: {step.witness.join(' + ')}</div>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export interface DocumentPanelProps {
  doc: SketchDoc;
  onRename: (name: string) => void;
  onExportSvg: () => void;
  onExportProject: () => void;
  onImportProject: (file: File) => void;
  onSave: () => void;
  dirty: boolean;
  saving: boolean;
  revision: number;
  storageNote: string;
  onNewDemoRect: () => void;
  onNewDemoTwo: () => void;
  onNewDemoTwoBridged: () => void;
  onNewEmpty: () => void;
}

export function DocumentPanel(props: DocumentPanelProps) {
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [name, setName] = React.useState(props.doc.name);
  React.useEffect(() => setName(props.doc.name), [props.doc.name]);
  return (
    <section className="side-section">
      <h2>工程</h2>
      <div className="stack">
        <div className="row">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() && name !== props.doc.name && props.onRename(name.trim())}
            style={{ flex: 1 }}
            aria-label="工程名称"
          />
          <button className="primary" onClick={props.onSave} disabled={props.saving}>
            {props.saving ? '保存中…' : props.dirty ? '保存更改' : '已保存'}
          </button>
        </div>
        <div className="tiny muted">
          {props.storageNote}　·　版本 <span className="mono">{props.revision}</span>
          {props.dirty ? ' · 有未保存更改' : ''}
        </div>
        <div className="row wrap">
          <button onClick={props.onExportSvg}>导出 SVG（含尺寸说明）</button>
          <button onClick={props.onExportProject}>导出工程 JSON</button>
          <button onClick={() => fileRef.current?.click()}>导入工程</button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) props.onImportProject(file);
              e.target.value = '';
            }}
          />
        </div>
        <div className="tiny muted">示例：</div>
        <div className="demo-grid">
          <button className="wide" onClick={props.onNewDemoRect}>验收矩形（A 固定、四边轴对齐、AB 水平差 4）</button>
          <button onClick={props.onNewDemoTwo}>两个独立矩形</button>
          <button onClick={props.onNewDemoTwoBridged}>两矩形 + 等差桥</button>
          <button className="wide" onClick={props.onNewEmpty}>新建空白草图</button>
        </div>
      </div>
    </section>
  );
}

export interface ProjectsPanelProps {
  projects: StoredProject[];
  activeId: string;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onRefresh: () => void;
}

export function ProjectsPanel(props: ProjectsPanelProps) {
  return (
    <section className="side-section">
      <h2>
        已保存工程 <span className="count">{props.projects.length}</span>
        <button className="small" onClick={props.onRefresh}>刷新</button>
      </h2>
      <div className="scroll-list">
        {props.projects.length === 0 && <div className="empty-note">还没有已保存工程。编辑后点击「保存更改」。</div>}
        {props.projects.map((p) => (
          <div key={p.id} className={`project-item ${p.id === props.activeId ? 'active' : ''}`}>
            <div className="grow">
              <div className="name">{p.name}</div>
              <div className="meta mono">
                {p.payload.points.length} 点 · {p.payload.constraints.length} 约束 · 版本 {p.revision}
              </div>
            </div>
            <button className="small" onClick={() => props.onOpen(p.id)} disabled={p.id === props.activeId}>
              打开
            </button>
            <button className="small ghost danger" onClick={() => props.onDelete(p.id)}>
              删除
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function ImportErrorDialog(props: { message: string; onClose: () => void }) {
  return (
    <Modal onClose={props.onClose}>
      <header>
        <h3>导入失败</h3>
      </header>
      <div className="body">
        <div style={{ color: '#b91c1c' }}>{props.message}</div>
      </div>
      <footer>
        <button className="primary" onClick={props.onClose}>好</button>
      </footer>
    </Modal>
  );
}

export function pointChips(doc: SketchDoc, ids: string[]): string[] {
  return ids.map((id) => {
    const c = doc.constraints.find((cc) => cc.id === id);
    return c ? `${id}: ${constraintPoints(c).map((p) => pointName(doc, p)).join('/')}` : id;
  });
}
