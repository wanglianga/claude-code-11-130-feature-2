import { useState } from 'react';
import type { DragPreview } from '../app/reducer';
import { SketchDoc, constraintPoints, describeConstraint, findPoint, pointName } from '../core/model';
import type { FreedomInfo } from '../core/solver';

export type Tool = 'select' | 'point' | 'segment' | 'dimension';
export type DimKind = 'horiz' | 'vert' | 'sameX' | 'sameY' | 'equalDiff' | 'fixed';

export interface ToolbarProps {
  tool: Tool;
  dimKind: DimKind;
  canUndo: boolean;
  canRedo: boolean;
  dragging: boolean;
  onTool: (tool: Tool) => void;
  onDimKind: (kind: DimKind) => void;
  onUndo: () => void;
  onRedo: () => void;
  onClearSelection: () => void;
  onFit: () => void;
}

export function Toolbar(props: ToolbarProps) {
  const tools: Array<{ id: Tool; label: string; hint: string }> = [
    { id: 'select', label: '选择', hint: '选择并拖动点（V）' },
    { id: 'point', label: '点', hint: '放置新点（P）' },
    { id: 'segment', label: '线段', hint: '连接两个点（L）' },
    { id: 'dimension', label: '尺寸', hint: '添加约束/尺寸（D）' },
  ];
  return (
    <div className="toolgroup" role="toolbar" aria-label="绘图工具">
      {tools.map((t) => (
        <button
          key={t.id}
          className={props.tool === t.id ? 'active' : ''}
          title={t.hint}
          onClick={() => props.onTool(t.id)}
        >
          {t.label}
        </button>
      ))}
      {props.tool === 'dimension' && (
        <select
          aria-label="约束类型"
          value={props.dimKind}
          onChange={(e) => props.onDimKind(e.target.value as DimKind)}
          style={{ marginLeft: 4 }}
        >
          <option value="horiz">有向水平差</option>
          <option value="vert">有向竖直差</option>
          <option value="sameX">两点同 X</option>
          <option value="sameY">两点同 Y</option>
          <option value="equalDiff">两组有向差相等</option>
          <option value="fixed">固定点坐标</option>
        </select>
      )}
      <div className="divider" />
      <button onClick={props.onUndo} disabled={!props.canUndo} title="撤销 (Ctrl+Z)">
        撤销
      </button>
      <button onClick={props.onRedo} disabled={!props.canRedo} title="重做 (Ctrl+Shift+Z)">
        重做
      </button>
      <button onClick={props.onClearSelection} title="清除选择 / 取消当前操作">
        清除选择
      </button>
      <button onClick={props.onFit} title="适配视图">
        适配
      </button>
      {props.dragging && <span className="badge drag" style={{ alignSelf: 'center' }}>拖动中</span>}
    </div>
  );
}

export interface InspectorProps {
  doc: SketchDoc;
  freedom: FreedomInfo;
  selection: { points: string[]; segments: string[]; constraints: string[] };
  onDeletePoint: (id: string) => void;
  onMovePointExact: (id: string, x: string, y: string) => void;
}

export function Inspector(props: InspectorProps) {
  const { doc, freedom, selection } = props;
  if (selection.points.length === 1) {
    const p = findPoint(doc, selection.points[0]);
    if (!p) return null;
    const related = doc.constraints.filter((c) => constraintPoints(c).includes(p.id));
    return (
      <section className="side-section">
        <h2>选中点 <span className="count">{p.name}</span></h2>
        <dl className="kv">
          <dt>X</dt>
          <dd className="mono">
            {p.x.toDisplay()} <span className={`badge ${freedom.free.has(`${p.id}:x`) ? 'free' : 'determined'}`}>{freedom.free.has(`${p.id}:x`) ? '自由' : '硬约束'}</span>
          </dd>
          <dt>Y</dt>
          <dd className="mono">
            {p.y.toDisplay()} <span className={`badge ${freedom.free.has(`${p.id}:y`) ? 'free' : 'determined'}`}>{freedom.free.has(`${p.id}:y`) ? '自由' : '硬约束'}</span>
          </dd>
          <dt>关联约束</dt>
          <dd>{related.length} 条</dd>
        </dl>
        <ExactMove key={p.id} pointId={p.id} x={p.x.toCanonical()} y={p.y.toCanonical()} onMove={props.onMovePointExact} />
        <div className="row" style={{ marginTop: 8 }}>
          <span className="tiny muted">双击画布上的点也可删除</span>
          <span className="spacer" style={{ flex: 1 }} />
          <button className="small danger" onClick={() => props.onDeletePoint(p.id)}>
            删除该点…
          </button>
        </div>
      </section>
    );
  }
  if (selection.constraints.length === 1) {
    const c = doc.constraints.find((cc) => cc.id === selection.constraints[0]);
    if (!c) return null;
    return (
      <section className="side-section">
        <h2>选中约束 <span className="count">{c.id}</span></h2>
        <div className="stack">
          <div className="tiny">{describeConstraint(doc, c)}</div>
          {(c.kind === 'horiz' || c.kind === 'vert') && (
            <div>
              尺寸值 <b className="mono">{c.delta.toDisplay()}</b>
            </div>
          )}
          <div className="tiny muted">引用点：{constraintPoints(c).map((id) => pointName(doc, id)).join('、')}</div>
        </div>
      </section>
    );
  }
  return null;
}

function ExactMove(props: {
  pointId: string;
  x: string;
  y: string;
  onMove: (id: string, x: string, y: string) => void;
}) {
  const [x, setX] = useState(props.x);
  const [y, setY] = useState(props.y);
  return (
    <div className="dim-editor" style={{ marginTop: 8 }}>
      <span className="tiny muted">精确拖动到</span>
      <input value={x} onChange={(e) => setX(e.target.value)} aria-label="目标 X" style={{ width: 64 }} />
      <input value={y} onChange={(e) => setY(e.target.value)} aria-label="目标 Y" style={{ width: 64 }} />
      <button className="small primary" onClick={() => props.onMove(props.pointId, x, y)}>
        拖动
      </button>
    </div>
  );
}

export interface SolvePanelProps {
  doc: SketchDoc;
  freedom: FreedomInfo;
  drag: { pointId: string; preview: DragPreview | null; blocked: boolean } | null;
  lastDrag: { pointId: string; moved: string[]; blocks: string[]; ms: number } | null;
}

export function SolvePanel(props: SolvePanelProps) {
  const { doc, freedom, drag, lastDrag } = props;
  return (
    <section className="side-section">
      <h2>求解状态</h2>
      <dl className="kv">
        <dt>自由度</dt>
        <dd>
          {freedom.degreesOfFreedom}
          {freedom.degreesOfFreedom === 0 ? '（完全确定）' : '（仍有可行解族）'}
        </dd>
        <dt>自由坐标</dt>
        <dd>{freedom.free.size} / {doc.points.length * 2}</dd>
        <dt>硬约束</dt>
        <dd>{doc.constraints.length} 条</dd>
      </dl>
      {drag && (
        <div className="hint-inline" style={{ marginTop: 8 }}>
          <div>
            <span className="badge drag">本次拖动条件</span>{' '}
            {pointName(doc, drag.pointId)} = 指针目标
            <span className="tiny muted">（临时，松手前不提交）</span>
          </div>
          {drag.preview && (
            <div className="stat-grid" style={{ marginTop: 5 }}>
              <span className="stat">求解变量 <b>{drag.preview.solveVariables}</b>/{drag.preview.totalVariables}</span>
              <span className="stat">块 <b>{drag.preview.blockIds.length}</b></span>
              <span className="stat">帧 <b>{drag.preview.frameMs.toFixed(2)}</b>ms</span>
              <span className="stat">移动 <b>{drag.preview.movedPoints.length}</b> 点</span>
            </div>
          )}
          {drag.blocked && (
            <div className="tiny" style={{ color: '#b91c1c', marginTop: 5 }}>
              指针位置与硬约束不相容 · 保持上一可行形状，不放松尺寸
            </div>
          )}
        </div>
      )}
      {!drag && lastDrag && (
        <div className="hint-inline" style={{ marginTop: 8 }}>
          上次提交：拖动 {pointName(doc, lastDrag.pointId)} 移动 {lastDrag.moved.length} 点，涉及 {lastDrag.blocks.length} 块（{lastDrag.ms.toFixed(2)}ms/帧）
        </div>
      )}
    </section>
  );
}

export interface DimensionHintProps {
  tool: Tool;
  dimKind: DimKind;
  picks: string[];
  needed: number;
  doc: SketchDoc;
  onClear: () => void;
}

const KIND_LABEL: Record<DimKind, string> = {
  horiz: '有向水平差',
  vert: '有向竖直差',
  sameX: '两点同 X',
  sameY: '两点同 Y',
  equalDiff: '两组有向差相等',
  fixed: '固定点坐标',
};

export function DimensionHint(props: DimensionHintProps) {
  if (props.tool !== 'dimension') {
    return (
      <div className="hint-inline">
        提示：选择工具后拖动点即可预览约束联动；选择「尺寸」工具添加约束。
      </div>
    );
  }
  return (
    <div className="hint-inline">
      <div>
        尺寸工具 · <b>{KIND_LABEL[props.dimKind]}</b> · 需要 {props.needed} 个点，已选 {props.picks.length}
        {props.picks.length > 0 && <>（{props.picks.map((id) => pointName(props.doc, id)).join(' → ')}）</>}
      </div>
      <div className="row" style={{ marginTop: 5 }}>
        <span className="tiny muted">
          {props.picks.length >= props.needed ? '已采集足够点，确认对话框中添加约束。' : '在画布上依次点选点。'}
        </span>
        <span style={{ flex: 1 }} />
        <button className="small" onClick={props.onClear} disabled={props.picks.length === 0}>
          清除已选
        </button>
      </div>
    </div>
  );
}
