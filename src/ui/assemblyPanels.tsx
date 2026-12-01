import * as React from 'react';
import { Frac, f } from '../core/fraction';
import {
  AssemblyConstraint,
  AssemblyDoc,
  AssemblyInstance,
  AssemblyIssue,
  PartTemplate,
  SolveMethod,
  constraintLabel,
  describeInstance,
  instanceVersion,
  versionLabel,
} from '../core/assembly';
import { AssemblyAcceptanceReport } from '../core/assemblyAcceptance';

export interface AssemblyCanvasProps {
  doc: AssemblyDoc;
  selectedInstance: string | null;
  highlightInstances: string[];
  showInterfaces: boolean;
  onSelectInstance: (id: string | null) => void;
}

const COLORS = ['#1d4ed8', '#0e7490', '#7c3aed', '#b45309', '#047857', '#be123c'];

/**
 * Assembly canvas. Each instance is drawn purely from its frozen local shape
 * translated by (tx, ty) — never re-solved here. Interface points are drawn as
 * full markers so the world coordinates used by the constraints are visible.
 */
export function AssemblyCanvas(props: AssemblyCanvasProps) {
  const { doc } = props;
  const shellRef = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState({ width: 800, height: 560 });

  React.useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const apply = () => {
      const rect = el.getBoundingClientRect();
      setSize({ width: Math.max(rect.width, 240), height: Math.max(rect.height, 240) });
    };
    const obs = new ResizeObserver(apply);
    obs.observe(el);
    apply();
    return () => obs.disconnect();
  }, []);

  const geometry = React.useMemo(() => buildGeometry(doc, size), [doc, size]);
  const highlight = new Set(props.highlightInstances);

  return (
    <div className="canvas-shell" ref={shellRef}>
      <svg width={size.width} height={size.height} onClick={() => props.onSelectInstance(null)}>
        <rect x={0} y={0} width={size.width} height={size.height} fill="#fdfdfe" />
        {geometry.gridLines}
        {doc.instances.map((inst, idx) => {
          const shape = geometry.instances.get(inst.id);
          if (!shape) {
            return (
              <g key={inst.id}>
                <text x={32} y={32 + idx * 18} fontSize={12} fill="#b91c1c">
                  实例 {inst.name}：缺少模板/版本
                </text>
              </g>
            );
          }
          const color = COLORS[idx % COLORS.length];
          const selected = props.selectedInstance === inst.id;
          const hl = highlight.has(inst.id);
          const hull = hullPoints(shape.segments);
          return (
            <g
              key={inst.id}
              data-instance={inst.id}
              onClick={(e) => {
                e.stopPropagation();
                props.onSelectInstance(inst.id);
              }}
              style={{ cursor: 'pointer' }}
            >
              {/* transparent hit area so clicks anywhere on the part select it */}
              {hull.length >= 3 && <polygon points={hull} fill="rgba(29,78,216,0.03)" />}
              {shape.segments.map((s, i) => (
                <line key={i} x1={s.a.x} y1={s.a.y} x2={s.b.x} y2={s.b.y} stroke={selected ? '#0f172a' : color} strokeWidth={selected ? 3 : 2} strokeLinecap="round" />
              ))}
              {props.showInterfaces &&
                shape.interfaces.map((f) => (
                  <g key={f.name} data-iface={`${inst.id}.${f.name}`}>
                    <rect x={f.sx - 5} y={f.sy - 5} width={10} height={10} fill="none" stroke="#b45309" strokeWidth={1.4} />
                    <line x1={f.sx - 5} y1={f.sy - 5} x2={f.sx + 5} y2={f.sy + 5} stroke="#b45309" strokeWidth={1} />
                    <line x1={f.sx + 5} y1={f.sy - 5} x2={f.sx - 5} y2={f.sy + 5} stroke="#b45309" strokeWidth={1} />
                    <text x={f.sx + 8} y={f.sy - 7} fontSize={9.5} fill="#92400e">
                      {inst.id}·{f.name}
                    </text>
                  </g>
                ))}
              <circle cx={shape.labelX} cy={shape.labelY} r={11} fill={hl ? '#f59e0b' : color} opacity={selected ? 1 : 0.9} />
              <text x={shape.labelX} y={shape.labelY + 4} textAnchor="middle" fontSize={10.5} fill="#fff" fontWeight={700}>
                {inst.id}
              </text>
              <text x={shape.labelX} y={shape.labelY - 15} textAnchor="middle" fontSize={9.5} fill={color}>
                {inst.name}
              </text>
            </g>
          );
        })}
      </svg>
      {doc.instances.length === 0 && (
        <div className="canvas-empty">装配为空 · 在右侧载入「双板装配」或「柜架（11 件）」示例</div>
      )}
    </div>
  );
}

interface Shape {
  segments: Array<{ a: { x: number; y: number }; b: { x: number; y: number } }>;
  interfaces: Array<{ name: string; sx: number; sy: number }>;
  labelX: number;
  labelY: number;
}

/** Bounding polygon in screen space for a transparent click target. */
function hullPoints(segments: Shape['segments']): string {
  const pts = segments.flatMap((s) => [s.a, s.b]);
  if (pts.length < 3) return '';
  const minX = Math.min(...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxY = Math.max(...pts.map((p) => p.y));
  return `${minX},${minY} ${maxX},${minY} ${maxX},${maxY} ${minX},${maxY}`;
}

function buildGeometry(doc: AssemblyDoc, size: { width: number; height: number }) {
  const number = (v: Frac) => Number(v.n) / Number(v.d);
  const worldPts: Array<{ x: number; y: number; id: string }> = [];
  for (const inst of doc.instances) {
    const version = instanceVersion(doc, inst);
    if (!version) continue;
    for (const local of Object.values(version.summary.local)) {
      worldPts.push({ x: number(local.x) + number(inst.tx), y: number(local.y) + number(inst.ty), id: inst.id });
    }
  }
  const pad = 70;
  let minX = 0;
  let maxX = 10;
  let minY = 0;
  let maxY = 6;
  if (worldPts.length) {
    minX = Math.min(...worldPts.map((p) => p.x));
    maxX = Math.max(...worldPts.map((p) => p.x));
    minY = Math.min(...worldPts.map((p) => p.y));
    maxY = Math.max(...worldPts.map((p) => p.y));
  }
  const spanX = Math.max(maxX - minX, 4);
  const spanY = Math.max(maxY - minY, 4);
  const scale = Math.max(0.5, Math.min((size.width - 2 * pad) / spanX, (size.height - 2 * pad) / spanY));
  const offsetX = (size.width - spanX * scale) / 2 - minX * scale;
  const offsetY = (size.height + spanY * scale) / 2 + minY * scale;
  const toPx = (x: number, y: number) => ({ x: offsetX + x * scale, y: offsetY - y * scale });

  const instances = new Map<string, Shape>();
  for (const inst of doc.instances) {
    const version = instanceVersion(doc, inst);
    if (!version) continue;
    const pts = version.summary.local;
    const tx = number(inst.tx);
    const ty = number(inst.ty);
    const segments = version.doc.segments
      .map((s) => {
        const a = pts[s.a];
        const b = pts[s.b];
        if (!a || !b) return null;
        return { a: toPx(number(a.x) + tx, number(a.y) + ty), b: toPx(number(b.x) + tx, number(b.y) + ty) };
      })
      .filter((s): s is { a: { x: number; y: number }; b: { x: number; y: number } } => Boolean(s));
    const interfaces = version.summary.interfaces.map((f) => {
      const p = toPx(number(f.x) + tx, number(f.y) + ty);
      return { name: f.name, sx: p.x, sy: p.y };
    });
    const xs = Object.values(pts).map((p) => number(p.x) + tx);
    const ys = Object.values(pts).map((p) => number(p.y) + ty);
    const center = toPx(xs.reduce((a, b) => a + b, 0) / Math.max(xs.length, 1), ys.reduce((a, b) => a + b, 0) / Math.max(ys.length, 1));
    instances.set(inst.id, { segments, interfaces, labelX: center.x, labelY: center.y });
  }

  const stepRaw = 48 * (spanX / Math.max(size.width - 2 * pad, 1));
  const step = niceStep(Math.max(stepRaw, 0.25));
  const lines: React.ReactNode[] = [];
  const startX = Math.floor(minX / step) * step;
  let k = 0;
  for (let x = startX; x <= maxX + step; x += step) {
    const sx = toPx(x, 0).x;
    lines.push(<line key={`v${k++}`} x1={sx} y1={0} x2={sx} y2={size.height} stroke="#eef2f7" />);
  }
  const startY = Math.floor(minY / step) * step;
  for (let y = startY; y <= maxY + step; y += step) {
    const sy = toPx(0, y).y;
    lines.push(<line key={`h${k++}`} x1={0} y1={sy} x2={size.width} y2={sy} stroke="#eef2f7" />);
  }
  return { instances, gridLines: <g>{lines}</g> };
}

function niceStep(raw: number): number {
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const candidates = [1, 2, 2.5, 5, 10].map((m) => m * pow);
  return candidates.find((c) => c >= raw) ?? candidates[candidates.length - 1];
}

// ---------------------------------------------------------------------------

export interface MethodBarProps {
  method: SolveMethod;
  onMethod: (m: SolveMethod) => void;
  onSolve: () => void;
  solving: boolean;
  lastStats: AssemblyStats | null;
}

export interface AssemblyStats {
  method: SolveMethod;
  variables: number;
  equations: number;
  internalEquations: number;
  distinctSummaries: number;
  interfaceVariables: number;
  moved: number;
}

export function MethodBar(props: MethodBarProps) {
  return (
    <section className="side-section">
      <h2>求解方法</h2>
      <div className="row wrap">
        <button className={props.method === 'global' ? 'active' : ''} onClick={() => props.onMethod('global')} title="联立全部实例平移的整体消元">
          全局消元
        </button>
        <button className={props.method === 'interface' ? 'active' : ''} onClick={() => props.onMethod('interface')} title="复用参数化内部方程摘要，解接口变量再回代">
          接口消元
        </button>
        <span style={{ flex: 1 }} />
        <button className="primary" onClick={props.onSolve} disabled={props.solving}>
          {props.solving ? '求解中…' : '求解并提交'}
        </button>
      </div>
      <div className="tiny muted" style={{ marginTop: 6 }}>
        两法都先冻结各件局部形状，只解平移装配。当前：<b>{props.method === 'global' ? '全局' : '接口'}</b>法。
      </div>
      {props.lastStats && (
        <div className="stat-grid" style={{ marginTop: 6 }}>
          <span className="stat">变量 <b>{props.lastStats.variables}</b></span>
          <span className="stat">装配方程 <b>{props.lastStats.equations}</b></span>
          <span className="stat">内部方程 <b>{props.lastStats.internalEquations}</b></span>
          <span className="stat">摘要 <b>{props.lastStats.distinctSummaries}</b></span>
          {props.lastStats.method === 'interface' && <span className="stat">接口变量 <b>{props.lastStats.interfaceVariables}</b></span>}
          <span className="stat">移动 <b>{props.lastStats.moved}</b></span>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------

export interface TemplatesPanelProps {
  doc: AssemblyDoc;
  onEditParam: (templateId: string, paramName: string, value: string) => void;
  onPublishAndAdopt: (templateId: string) => void;
  onRebindInterface: (templateId: string, ifaceName: string, pointId: string) => void;
  onDeleteTemplate: (templateId: string) => void;
}

/** Templates: parameter defaults, publish/adopt, interface identity. */
export function TemplatesPanel(props: TemplatesPanelProps) {
  const { doc } = props;
  return (
    <section className="side-section">
      <h2>
        零件模板 <span className="count">{doc.templates.length}</span>
      </h2>
      {doc.templates.length === 0 && <div className="empty-note">还没有模板。</div>}
      <div className="stack">
        {doc.templates.map((tpl) => {
          const inUse = doc.instances.filter((i) => i.templateId === tpl.id).length;
          const latest = tpl.versions[tpl.versions.length - 1];
          return (
            <div key={tpl.id} className="tpl-card">
              <div className="row">
                <b>{tpl.name}</b>
                <span className="tiny muted">{tpl.id}</span>
                <span style={{ flex: 1 }} />
                <span className="badge soft">{tpl.versions.length} 版 · {inUse} 件</span>
                <button className="small ghost danger" onClick={() => props.onDeleteTemplate(tpl.id)} disabled={inUse > 0} title={inUse > 0 ? '仍有实例引用，不能删除' : '删除模板'}>
                  删除
                </button>
              </div>
              <div className="tiny muted">参数尺寸：</div>
              <div className="stack" style={{ marginTop: 4 }}>
                {tpl.params.map((p) => {
                  const con = tpl.baseDoc.constraints.find((c) => c.id === p.constraintId);
                  const current = con && (con.kind === 'horiz' || con.kind === 'vert') ? con.delta.toCanonical() : '?';
                  return (
                    <div className="row" key={p.name}>
                      <span className="tiny" style={{ width: 48 }}>{p.name}</span>
                      <input
                        type="text"
                        defaultValue={current}
                        aria-label={`${tpl.name}-${p.name}`}
                        style={{ width: 74 }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') props.onEditParam(tpl.id, p.name, (e.target as HTMLInputElement).value);
                        }}
                        onBlur={(e) => props.onEditParam(tpl.id, p.name, e.target.value)}
                      />
                      <span className="tiny muted">绑定 {p.constraintId}</span>
                    </div>
                  );
                })}
              </div>
              <div className="row wrap" style={{ marginTop: 6 }}>
                <button className="small primary" onClick={() => props.onPublishAndAdopt(tpl.id)}>
                  发布新版本并采用
                </button>
                <span className="tiny muted">最新 {latest ? versionLabel(tpl, latest.id) : '—'}</span>
              </div>
              <div className="tiny muted">接口：{tpl.interfaces.map((i) => `${i.name}@${i.pointId}`).join('、')}</div>
              <RebindRow template={tpl} onRebind={props.onRebindInterface} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function RebindRow(props: { template: PartTemplate; onRebind: (templateId: string, iface: string, pointId: string) => void }) {
  const [iface, setIface] = React.useState(props.template.interfaces[0]?.name ?? '');
  const [pointId, setPointId] = React.useState('');
  if (!props.template.interfaces.length) return null;
  return (
    <div className="row wrap" style={{ marginTop: 4 }}>
      <span className="tiny muted">改接口身份：</span>
      <select value={iface} onChange={(e) => setIface(e.target.value)} aria-label="接口">
        {props.template.interfaces.map((i) => (
          <option key={i.name} value={i.name}>{i.name}</option>
        ))}
      </select>
      <input type="text" placeholder="点编号" value={pointId} onChange={(e) => setPointId(e.target.value)} style={{ width: 70 }} aria-label="目标点" />
      <button className="small" onClick={() => props.onRebind(props.template.id, iface, pointId.trim())} disabled={!pointId.trim()}>
        改绑
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------

export interface InstancesPanelProps {
  doc: AssemblyDoc;
  selectedInstance: string | null;
  onSelectInstance: (id: string | null) => void;
}

export function InstancesPanel(props: InstancesPanelProps) {
  const { doc } = props;
  return (
    <section className="side-section">
      <h2>
        实例 <span className="count">{doc.instances.length}</span>
      </h2>
      <div className="list" style={{ maxHeight: 320 }}>
        {doc.instances.length === 0 && <div className="empty-note">还没有实例。</div>}
        {doc.instances.map((inst) => {
          const tpl = doc.templates.find((t) => t.id === inst.templateId);
          const version = instanceVersion(doc, inst);
          const params = Object.entries(inst.params).map(([k, v]) => `${k}=${v}`).join(' ');
          return (
            <div
              key={inst.id}
              className={`item ${props.selectedInstance === inst.id ? 'selected' : ''}`}
              onClick={() => props.onSelectInstance(inst.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter') props.onSelectInstance(inst.id);
              }}
            >
              <span className="mono" style={{ fontWeight: 600, minWidth: 26 }}>{inst.id}</span>
              <span className="grow">
                <span className="tiny">{inst.name}</span>
                <span className="tiny muted"> · {tpl?.name ?? inst.templateId} {version ? `${versionLabel(tpl, version.id)}` : `${inst.versionId}?`}</span>
              </span>
              <span className="tiny muted mono">({inst.tx.toDisplay()}, {inst.ty.toDisplay()})</span>
              <span className="badge soft hide-sm">{params}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function InstanceDetail(props: { doc: AssemblyDoc; instance: AssemblyInstance }) {
  const { doc, instance } = props;
  const tpl = doc.templates.find((t) => t.id === instance.templateId);
  const version = instanceVersion(doc, instance);
  const params = Object.entries(instance.params).map(([k, v]) => `${k}=${v}`).join('、');
  return (
    <section className="side-section">
      <h2>选中实例 <span className="count">{instance.id}</span></h2>
      <dl className="kv">
        <dt>名称</dt>
        <dd>{instance.name}</dd>
        <dt>模板</dt>
        <dd>{tpl?.name ?? instance.templateId}（{instance.templateId}）</dd>
        <dt>版本（固定）</dt>
        <dd>{version ? versionLabel(tpl, version.id) : `${instance.versionId}（缺失）`}</dd>
        <dt>参数</dt>
        <dd className="mono">{params || '—'}</dd>
        <dt>平移</dt>
        <dd className="mono">({instance.tx.toDisplay()}, {instance.ty.toDisplay()})</dd>
      </dl>
      <div className="tiny muted" style={{ marginTop: 5 }}>{describeInstance(doc, instance)}</div>
    </section>
  );
}

// ---------------------------------------------------------------------------

export interface ConstraintsPanelProps {
  doc: AssemblyDoc;
  onEditDelta: (id: string, value: string) => void;
  onDelete: (id: string) => void;
  onAdd: (draft: AssemblyConstraint) => void;
}

const CONSTRAINT_KINDS = [
  { kind: 'horiz', label: '右方有向差' },
  { kind: 'vert', label: '上方有向差' },
  { kind: 'sameX', label: '接口同 X' },
  { kind: 'sameY', label: '接口同 Y' },
] as const;

export function ConstraintsPanel(props: ConstraintsPanelProps) {
  const { doc } = props;
  return (
    <section className="side-section">
      <h2>
        装配约束 <span className="count">{doc.constraints.length}</span>
      </h2>
      <div className="list" style={{ maxHeight: 260 }}>
        {doc.constraints.length === 0 && <div className="empty-note">还没有装配约束。</div>}
        {doc.constraints.map((c) => (
          <div key={c.id} className="item" style={{ cursor: 'default' }}>
            <span className="mono tiny" style={{ minWidth: 30, color: '#1d4ed8', fontWeight: 600 }}>{c.id}</span>
            <span className="grow tiny">{constraintLabel(doc, c)}</span>
            {(c.kind === 'horiz' || c.kind === 'vert') && (
              <input
                type="text"
                defaultValue={c.delta.toCanonical()}
                style={{ width: 56 }}
                aria-label={`间距-${c.id}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') props.onEditDelta(c.id, (e.target as HTMLInputElement).value);
                }}
                onBlur={(e) => props.onEditDelta(c.id, e.target.value)}
              />
            )}
            {c.kind !== 'pin' && (
              <button className="small ghost danger" onClick={() => props.onDelete(c.id)}>删</button>
            )}
          </div>
        ))}
      </div>
      <AddConstraintForm doc={doc} onAdd={props.onAdd} />
    </section>
  );
}

function AddConstraintForm(props: { doc: AssemblyDoc; onAdd: (c: AssemblyConstraint) => void }) {
  const { doc } = props;
  const ifaceOptions = React.useMemo(() => {
    const out: Array<{ instance: string; iface: string; label: string }> = [];
    for (const inst of doc.instances) {
      const version = instanceVersion(doc, inst);
      if (!version) continue;
      for (const f of version.summary.interfaces) out.push({ instance: inst.id, iface: f.name, label: `${inst.name}.${f.name}` });
    }
    return out;
  }, [doc]);
  const [kind, setKind] = React.useState<(typeof CONSTRAINT_KINDS)[number]['kind']>('horiz');
  const [a, setA] = React.useState(0);
  const [b, setB] = React.useState(ifaceOptions.length > 1 ? 1 : 0);
  const [delta, setDelta] = React.useState('2');
  if (ifaceOptions.length < 2) return null;
  const make = (): { ok: boolean; constraint?: AssemblyConstraint; error?: string } => {
    const oa = ifaceOptions[a];
    const ob = ifaceOptions[b];
    if (!oa || !ob) return { ok: false, error: '接口缺失' };
    const id = `A${doc.nextConstraint}`;
    if (kind === 'sameX' || kind === 'sameY') {
      return { ok: true, constraint: { kind, id, a: { instance: oa.instance, iface: oa.iface }, b: { instance: ob.instance, iface: ob.iface } } };
    }
    let d: Frac;
    try {
      d = f(delta);
    } catch {
      return { ok: false, error: '间距不是合法有理数' };
    }
    return { ok: true, constraint: { kind, id, a: { instance: oa.instance, iface: oa.iface }, b: { instance: ob.instance, iface: ob.iface }, delta: d } };
  };
  return (
    <div className="stack" style={{ marginTop: 8 }}>
      <div className="row wrap">
        <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="装配约束类型">
          {CONSTRAINT_KINDS.map((k) => (
            <option key={k.kind} value={k.kind}>{k.label}</option>
          ))}
        </select>
        <select value={a} onChange={(e) => setA(Number(e.target.value))} aria-label="接口A">
          {ifaceOptions.map((o, i) => <option key={`a${i}`} value={i}>{o.label}</option>)}
        </select>
        <select value={b} onChange={(e) => setB(Number(e.target.value))} aria-label="接口B">
          {ifaceOptions.map((o, i) => <option key={`b${i}`} value={i}>{o.label}</option>)}
        </select>
        {(kind === 'horiz' || kind === 'vert') && (
          <input type="text" value={delta} onChange={(e) => setDelta(e.target.value)} style={{ width: 60 }} aria-label="间距值" />
        )}
        <button
          className="small"
          onClick={() => {
            const r = make();
            if (r.ok && r.constraint) props.onAdd(r.constraint);
          }}
        >
          加约束
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

export function IssuesPanel(props: { issues: AssemblyIssue[]; provenance: AssemblyIssue[] }) {
  return (
    <section className="side-section">
      <h2>定位与来源校验</h2>
      {props.issues.length === 0 && props.provenance.length === 0 && (
        <div className="tiny" style={{ color: '#047857' }}>无待处理问题，模板与实例来源一致。</div>
      )}
      {props.issues.length > 0 && (
        <div className="stack" style={{ marginBottom: 8 }}>
          <div className="tiny muted">求解 / 装配问题</div>
          {props.issues.map((i, idx) => (
            <div key={idx} className="issue-row error">
              <span className="badge error">{scopeLabel(i.scope)}</span>
              <span className="tiny">{i.message}</span>
            </div>
          ))}
        </div>
      )}
      {props.provenance.length > 0 && (
        <div className="stack">
          <div className="tiny muted">来源校验（模板 / 版本 / 参数 / 接口身份）</div>
          {props.provenance.map((i, idx) => (
            <div key={idx} className="issue-row warn">
              <span className="badge warn">{scopeLabel(i.scope)}</span>
              <span className="tiny">{i.message}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function scopeLabel(scope: AssemblyIssue['scope']): string {
  switch (scope) {
    case 'missing-interface': return '缺接口';
    case 'missing-template': return '缺模板';
    case 'template-unsolvable': return '模板无解';
    case 'instance-conflict': return '实例矛盾';
    case 'identity-change': return '接口换身份';
    case 'params-mismatch': return '参数不符';
    case 'stale-release-ref': return '发布稿失效';
    default: return scope;
  }
}

// ---------------------------------------------------------------------------

export function ReleasesPanel(props: { doc: AssemblyDoc; onFreeze: () => void; onCompare: (releaseIndex: number) => void }) {
  const { doc } = props;
  return (
    <section className="side-section">
      <h2>
        装配发布稿 <span className="count">{doc.releases.length}</span>
        <button className="small" onClick={props.onFreeze}>冻结当前为发布稿</button>
      </h2>
      {doc.releases.length === 0 && <div className="empty-note">还没有发布稿。发布稿是不可变快照，采用新版不会改写它。</div>}
      <div className="stack">
        {doc.releases.map((r, idx) => (
          <div key={r.id} className="release-row">
            <span className="grow tiny">{r.label} · {r.method} 法 · {r.instances.length} 件</span>
            <button className="small" onClick={() => props.onCompare(idx)}>核对当前</button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function AdoptionPreviewDialog(props: {
  preview: {
    affected: string[];
    movements: Array<{ instance: string; before: { x: string; y: string }; after: { x: string; y: string } }>;
    unsatisfiable: Array<{ id: string; label: string }>;
    issues: AssemblyIssue[];
    summariesBefore: number;
    summariesAfter: number;
    rebuiltInstances: string[];
    ok: boolean;
  };
  instanceName: (id: string) => string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { preview } = props;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onCancel(); }}>
      <div className="modal">
        <header>
          <h3>采用新模板版本 · 预览</h3>
          <div className="tiny muted">整套可行才会一次性提交；任一件无解都不改动任何实例。</div>
        </header>
        <div className="body">
          <div className={`banner ${preview.ok ? 'success' : 'error'}`} style={{ position: 'static' }}>
            {preview.ok ? '整套可行，可确认采用' : '存在不能满足的约束，不能采用'}
          </div>
          <div className="preview-list">
            <div className="pl-head">受影响实例（{preview.affected.length}）与原点的变化</div>
            <ul>
              {preview.movements.map((m) => (
                <li key={m.instance}>
                  <span className="mono">{m.instance}</span> {props.instanceName(m.instance)}：({m.before.x}, {m.before.y}) → ({m.after.x}, {m.after.y})
                  {m.before.x !== m.after.x || m.before.y !== m.after.y ? <span className="badge warn" style={{ marginLeft: 6 }}>平移改变</span> : null}
                </li>
              ))}
            </ul>
          </div>
          {preview.unsatisfiable.length > 0 && (
            <div className="preview-list">
              <div className="pl-head">不能满足的接口约束（{preview.unsatisfiable.length}）</div>
              <ul>
                {preview.unsatisfiable.map((u) => (
                  <li key={u.id}><span className="mono" style={{ color: '#b91c1c' }}>{u.id}</span> {u.label}</li>
                ))}
              </ul>
            </div>
          )}
          {preview.issues.length > 0 && (
            <div className="preview-list">
              <div className="pl-head">定位问题</div>
              <ul>
                {preview.issues.map((i, idx) => (
                  <li key={idx}><span className="badge error">{scopeLabel(i.scope)}</span> {i.message}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="tiny muted">
            摘要数量：{preview.summariesBefore} → {preview.summariesAfter}；重建实例 {preview.rebuiltInstances.length} 个。
          </div>
        </div>
        <footer>
          <button onClick={props.onCancel}>取消</button>
          <button className="primary" disabled={!preview.ok} onClick={props.onConfirm}>确认采用（整批提交）</button>
        </footer>
      </div>
    </div>
  );
}

export function AssemblyAcceptancePanel(props: { report: AssemblyAcceptanceReport; onRefresh: () => void }) {
  return (
    <section className="side-section">
      <h2>
        装配验收自检
        <button className="small" onClick={props.onRefresh}>重新运行</button>
      </h2>
      <div className="tiny muted" style={{ marginBottom: 8 }}>
        与画布同一求解器；{props.report.allPassed ? '全部通过' : '存在失败项'}。
      </div>
      <div className="stack">
        {props.report.steps.map((step) => (
          <div key={step.id} className={`accept-step ${step.pass ? 'pass' : 'fail'}`}>
            <div className="head">
              <span>{step.pass ? '✓' : '✗'}</span>
              <span>{step.title}</span>
            </div>
            <ul>
              {step.details.map((d, i) => (<li key={i}>{d}</li>))}
            </ul>
            <div className="stat-grid">
              {Object.entries(step.stats).map(([k, v]) => (
                <span className="stat" key={k}>{k}: <b>{Array.isArray(v) ? v.join(',') : v}</b></span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
