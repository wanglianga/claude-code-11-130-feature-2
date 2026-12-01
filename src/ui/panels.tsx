import * as React from 'react';
import { Constraint, SketchDoc, constraintPoints, describeConstraint, findPoint, pointName } from '../core/model';
import type { FreedomInfo } from '../core/solver';
import type { AcceptanceReport } from '../core/acceptance';
import type { StoredProject } from '../store/db';

export interface GeometryPanelProps {
  doc: SketchDoc;
  freedom: FreedomInfo;
  selectedPoints: string[];
  selectedSegments: string[];
  selectedConstraints: string[];
  highlight: string[];
  hoverConstraint: string | null;
  editingConstraint: string | null;
  onSelectPoint: (id: string, additive: boolean) => void;
  onSelectSegment: (id: string, additive: boolean) => void;
  onSelectConstraint: (id: string, additive: boolean) => void;
  onHoverConstraint: (id: string | null) => void;
  onDeletePoint: (id: string) => void;
  onDeleteConstraint: (id: string) => void;
  onDeleteSegment: (id: string) => void;
  onEditConstraint: (id: string | null) => void;
  onChangeDimension: (id: string, value: string) => void;
}

export function GeometryPanel(props: GeometryPanelProps) {
  const { doc, freedom } = props;
  const highlightSet = new Set(props.highlight);
  const highlightedPoints = new Set<string>();
  for (const c of doc.constraints) {
    if (highlightSet.has(c.id) || props.hoverConstraint === c.id) {
      for (const id of constraintPoints(c)) highlightedPoints.add(id);
    }
  }
  return (
    <div>
      <section className="side-section">
        <h2>
          点 <span className="count">{doc.points.length}</span>
        </h2>
        <div className="list">
          {doc.points.length === 0 && <div className="empty-note">还没有点。用「点」工具在画布上放置。</div>}
          {doc.points.map((p) => {
            const xFree = freedom.free.has(`${p.id}:x`);
            const yFree = freedom.free.has(`${p.id}:y`);
            const free = xFree || yFree;
            const selected = props.selectedPoints.includes(p.id);
            const hl = highlightedPoints.has(p.id);
            return (
              <div
                key={p.id}
                className={`item ${selected ? 'selected' : ''} ${hl ? 'highlight' : ''}`}
                onClick={(e) => props.onSelectPoint(p.id, e.shiftKey)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') props.onSelectPoint(p.id, e.shiftKey);
                }}
              >
                <span className="mono" style={{ fontWeight: 600, minWidth: 46 }}>{p.name}</span>
                <span className="grow mono tiny muted">
                  ({p.x.toDisplay()}, {p.y.toDisplay()})
                </span>
                <span className={`badge ${free ? 'free' : 'determined'}`}>{free ? '自由' : '已确定'}</span>
                <button
                  className="small ghost"
                  title={`删除 ${p.name}（会先预览关联约束）`}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onDeletePoint(p.id);
                  }}
                >
                  删除
                </button>
              </div>
            );
          })}
        </div>
        <div className="legend" style={{ marginTop: 7 }}>
          <span><i className="swatch" style={{ background: '#fff', border: '2px solid #2563eb' }} />自由坐标</span>
          <span><i className="swatch" style={{ background: '#dcfce7', border: '2px solid #047857' }} />硬约束确定</span>
          <span><i className="swatch" style={{ background: '#ede9fe', border: '2px solid #6d28d9' }} />本次拖动条件</span>
        </div>
      </section>

      <section className="side-section">
        <h2>
          线段 <span className="count">{doc.segments.length}</span>
        </h2>
        <div className="list">
          {doc.segments.length === 0 && <div className="empty-note">没有线段。</div>}
          {doc.segments.map((s) => (
            <div
              key={s.id}
              className={`item ${props.selectedSegments.includes(s.id) ? 'selected' : ''}`}
              onClick={(e) => props.onSelectSegment(s.id, e.shiftKey)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter') props.onSelectSegment(s.id, e.shiftKey);
              }}
            >
              <span className="mono tiny" style={{ minWidth: 34 }}>{s.id}</span>
              <span className="grow tiny">
                {pointName(doc, s.a)} → {pointName(doc, s.b)}
              </span>
              <button
                className="small ghost"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onDeleteSegment(s.id);
                }}
              >
                删除
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="side-section">
        <h2>
          硬约束 <span className="count">{doc.constraints.length}</span>
        </h2>
        <div className="list">
          {doc.constraints.length === 0 && <div className="empty-note">没有约束。用「尺寸」工具点击两个点添加。</div>}
          {doc.constraints.map((c) => {
            const isDim = c.kind === 'horiz' || c.kind === 'vert';
            const active = highlightSet.has(c.id) || props.hoverConstraint === c.id;
            const selected = props.selectedConstraints.includes(c.id);
            return (
              <div key={c.id}>
                <div
                  className={`item ${selected ? 'selected' : ''} ${active ? 'highlight' : ''}`}
                  onMouseEnter={() => props.onHoverConstraint(c.id)}
                  onMouseLeave={() => props.onHoverConstraint(null)}
                  onClick={(e) => props.onSelectConstraint(c.id, e.shiftKey)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') props.onSelectConstraint(c.id, e.shiftKey);
                  }}
                >
                  <span className="mono tiny" style={{ minWidth: 34, color: '#1d4ed8', fontWeight: 600 }}>{c.id}</span>
                  <span className="grow tiny">{describeConstraint(doc, c)}</span>
                  {isDim && (
                    <button
                      className="small"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onEditConstraint(props.editingConstraint === c.id ? null : c.id);
                      }}
                    >
                      改尺寸
                    </button>
                  )}
                  <button
                    className="small ghost danger"
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onDeleteConstraint(c.id);
                    }}
                  >
                    删除
                  </button>
                </div>
                {props.editingConstraint === c.id && isDim && (
                  <DimensionEditor
                    constraint={c}
                    onSubmit={(value) => props.onChangeDimension(c.id, value)}
                    onCancel={() => props.onEditConstraint(null)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function DimensionEditor(props: { constraint: Constraint; onSubmit: (value: string) => void; onCancel: () => void }) {
  const initial =
    props.constraint.kind === 'horiz' || props.constraint.kind === 'vert'
      ? props.constraint.delta.toCanonical()
      : '0';
  const [text, setText] = React.useState(initial);
  return (
    <div className="dim-editor">
      <span className="mono tiny">{props.constraint.id}</span>
      <input
        type="text"
        value={text}
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') props.onSubmit(text);
          if (e.key === 'Escape') props.onCancel();
        }}
        aria-label="尺寸值"
      />
      <span className="tiny muted">小数或分数 a/b</span>
      <button className="small primary" onClick={() => props.onSubmit(text)}>
        应用
      </button>
      <button className="small" onClick={props.onCancel}>
        取消
      </button>
    </div>
  );
}

export interface DocumentPanelProps {
  doc: SketchDoc;
  dirty: boolean;
  saving: boolean;
  revision: number;
  storageNote: string;
  onRename: (name: string) => void;
  onSave: () => void;
  onExportSvg: () => void;
  onExportProject: () => void;
  onImportProject: (file: File) => void;
  onDemoRect: () => void;
  onDemoTwo: () => void;
  onDemoBridged: () => void;
  onNewEmpty: () => void;
}

export function DocumentPanel(props: DocumentPanelProps) {
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [name, setName] = React.useState(props.doc.name);
  React.useEffect(() => setName(props.doc.name), [props.doc.name]);
  const commitName = () => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== props.doc.name) props.onRename(trimmed);
  };
  return (
    <section className="side-section">
      <h2>工程</h2>
      <div className="stack">
        <div className="row">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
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
        <div className="tiny muted">载入示例：</div>
        <div className="demo-grid">
          <button className="wide" onClick={props.onDemoRect}>
            验收矩形（A 固定、四边轴对齐、AB 水平差 4）
          </button>
          <button onClick={props.onDemoTwo}>两个独立矩形</button>
          <button onClick={props.onDemoBridged}>两矩形 + 等差桥</button>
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
        <button className="small" onClick={props.onRefresh}>
          刷新
        </button>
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
            <button className="small" onClick={() => props.onOpen(p.id)}>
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

export function AcceptancePanel(props: { report: AcceptanceReport; onRefresh: () => void }) {
  return (
    <section className="side-section">
      <h2>
        验收自检
        <button className="small" onClick={props.onRefresh}>
          重新运行
        </button>
      </h2>
      <div className="tiny muted" style={{ marginBottom: 8 }}>
        使用与画布相同的求解器，{props.report.allPassed ? '全部通过' : '存在失败项'}。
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
              <div className="tiny mono" style={{ color: '#7f1d1d' }}>
                witness: {step.witness.join(' + ')}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export function pointDisplay(doc: SketchDoc, id: string): string {
  const p = findPoint(doc, id);
  return p ? `${p.name} (${p.x.toDisplay()}, ${p.y.toDisplay()})` : id;
}
