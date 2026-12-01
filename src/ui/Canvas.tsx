import { useEffect, useMemo, useRef, useState } from 'react';
import { Frac } from '../core/fraction';
import { SketchDoc, constraintPoints, findPoint } from '../core/model';
import { analyzeFreedom } from '../core/solver';
import { Camera, ScreenPoint, toScreen, toSketchRounded } from '../core/projection';
import type { DragPreview } from '../app/reducer';

type Tool = 'select' | 'point' | 'segment' | 'dimension';
type DimKind = 'horiz' | 'vert' | 'sameX' | 'sameY' | 'equalDiff' | 'fixed';

export interface CanvasCallbacks {
  onAddPoint: (x: Frac, y: Frac) => void;
  onSelect: (target: { point?: string; segment?: string; constraint?: string }, additive: boolean) => void;
  onHoverConstraint: (id: string | null) => void;
  onDragStart: (pointId: string) => void;
  onDragMove: (x: Frac, y: Frac) => void;
  onDragEnd: () => void;
  onDragCancel: () => void;
  onSegmentClick: (pointId: string) => void;
  onDimensionPick: (pointId: string) => void;
  onBackground: () => void;
  onDeletePoint: (pointId: string) => void;
}

export interface CanvasProps {
  doc: SketchDoc;
  camera: Camera;
  tool: Tool;
  dimKind: DimKind;
  selectedPoints: string[];
  selectedSegments: string[];
  selectedConstraints: string[];
  highlight: string[];
  hoverConstraint: string | null;
  drag: {
    pointId: string;
    pointer: ScreenPoint | null;
    preview: DragPreview | null;
    blocked: boolean;
  } | null;
  pendingSegmentFrom: string | null;
  dimensionPicks: string[];
  onCameraChange: (camera: Camera) => void;
  /** Reports the measured canvas size so the shell can fit the camera. */
  onResize: (size: { width: number; height: number }) => void;
  callbacks: CanvasCallbacks;
}

interface DragSession {
  pointId: string;
  startSx: number;
  startSy: number;
  moved: boolean;
}

const SNAP = 0.25;
const HIT = 11;

export default function Canvas(props: CanvasProps) {
  const { doc, camera, tool, selectedPoints, selectedSegments, highlight, drag } = props;
  const shellRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [hoverPoint, setHoverPoint] = useState<string | null>(null);
  const [dragSession, setDragSession] = useState<DragSession | null>(null);
  const [pan, setPan] = useState<{ sx: number; sy: number; camera: Camera } | null>(null);

  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const apply = () => {
      const rect = el.getBoundingClientRect();
      const next = { width: Math.max(rect.width, 200), height: Math.max(rect.height, 200) };
      setSize(next);
      props.onResize(next);
    };
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    apply();
    return () => observer.disconnect();
    // onResize is a stable callback from the shell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const freedom = useMemo(() => analyzeFreedom(doc), [doc]);

  const localPoint = (event: React.PointerEvent): { sx: number; sy: number } => {
    const rect = svgRef.current!.getBoundingClientRect();
    return { sx: event.clientX - rect.left, sy: event.clientY - rect.top };
  };

  const hitPoint = (sx: number, sy: number): string | null => {
    let best: { id: string; d: number } | null = null;
    for (const p of doc.points) {
      const pos = toScreen(camera, p.x, p.y);
      const d = Math.hypot(pos.x - sx, pos.y - sy);
      if (d <= HIT && (!best || d < best.d)) best = { id: p.id, d };
    }
    return best?.id ?? null;
  };

  const hitSegment = (sx: number, sy: number): string | null => {
    let best: { id: string; d: number } | null = null;
    for (const s of doc.segments) {
      const a = findPoint(doc, s.a);
      const b = findPoint(doc, s.b);
      if (!a || !b) continue;
      const pa = toScreen(camera, a.x, a.y);
      const pb = toScreen(camera, b.x, b.y);
      const d = distanceToSegment(sx, sy, pa, pb);
      if (d <= 6 && (!best || d < best.d)) best = { id: s.id, d };
    }
    return best?.id ?? null;
  };

  const beginPan = (event: React.PointerEvent) => {
    setPan({ sx: event.clientX, sy: event.clientY, camera });
  };

  const onPointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0 && event.button !== 1) return;
    (event.target as Element).setPointerCapture?.(event.pointerId);
    const { sx, sy } = localPoint(event);
    const pointId = hitPoint(sx, sy);

    if (event.button === 1 || event.altKey) {
      beginPan(event);
      return;
    }

    if (tool === 'point') {
      const p = toSketchRounded(camera, sx, sy, SNAP);
      props.callbacks.onAddPoint(p.x, p.y);
      return;
    }

    if (tool === 'segment') {
      if (pointId) {
        props.callbacks.onSegmentClick(pointId);
        return;
      }
      const p = toSketchRounded(camera, sx, sy, SNAP);
      props.callbacks.onAddPoint(p.x, p.y);
      return;
    }

    if (tool === 'dimension') {
      if (pointId) props.callbacks.onDimensionPick(pointId);
      return;
    }

    // select tool
    if (pointId) {
      props.callbacks.onSelect({ point: pointId }, event.shiftKey);
      setDragSession({ pointId, startSx: sx, startSy: sy, moved: false });
      return;
    }
    const segId = hitSegment(sx, sy);
    if (segId) {
      props.callbacks.onSelect({ segment: segId }, event.shiftKey);
      return;
    }
    props.callbacks.onBackground();
    beginPan(event);
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const { sx, sy } = localPoint(event);
    if (pan) {
      const rect = svgRef.current!.getBoundingClientRect();
      void rect;
      const scale = pan.camera.scale;
      const dx = (event.clientX - pan.sx) * scale;
      const dy = (event.clientY - pan.sy) * scale;
      props.onCameraChange({ ...pan.camera, originX: pan.camera.originX - dx, originY: pan.camera.originY + dy });
      return;
    }
    if (dragSession) {
      const dist = Math.hypot(sx - dragSession.startSx, sy - dragSession.startSy);
      if (!dragSession.moved && dist > 3) {
        setDragSession({ ...dragSession, moved: true });
        props.callbacks.onDragStart(dragSession.pointId);
        const p = toSketchRounded(camera, sx, sy, SNAP);
        props.callbacks.onDragMove(p.x, p.y);
      } else if (dragSession.moved) {
        const p = toSketchRounded(camera, sx, sy, SNAP);
        props.callbacks.onDragMove(p.x, p.y);
      }
      return;
    }
    const hovered = hitPoint(sx, sy);
    setHoverPoint(hovered);
  };

  const endInteraction = () => {
    if (pan) setPan(null);
    if (dragSession) {
      if (dragSession.moved) props.callbacks.onDragEnd();
      setDragSession(null);
    }
  };

  const onPointerUp = (event: React.PointerEvent) => {
    if (event.button === 2) return;
    endInteraction();
  };

  const onDoubleClick = (event: React.MouseEvent) => {
    const rect = svgRef.current!.getBoundingClientRect();
    const pointId = hitPoint(event.clientX - rect.left, event.clientY - rect.top);
    if (pointId) props.callbacks.onDeletePoint(pointId);
  };

  const onWheel = (event: React.WheelEvent) => {
    event.preventDefault();
    const rect = svgRef.current!.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
    const nextScale = Math.min(Math.max(camera.scale / factor, 0.01), 400);
    const worldX = mx * camera.scale + camera.originX;
    const worldY = camera.originY - my * camera.scale;
    props.onCameraChange({
      scale: nextScale,
      originX: worldX - mx * nextScale,
      originY: worldY + my * nextScale,
    });
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (dragSession?.moved) {
          props.callbacks.onDragCancel();
        }
        setDragSession(null);
        setPan(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dragSession, props]);

  const renderDoc = doc;

  const highlightSet = new Set(highlight);
  const highlightPoints = useMemo(() => {
    const set = new Set<string>();
    for (const c of doc.constraints) {
      if (highlightSet.has(c.id) || c.id === props.hoverConstraint) {
        for (const pid of constraintPoints(c)) set.add(pid);
      }
    }
    return set;
  }, [doc, highlight, props.hoverConstraint]);

  const dragPoint = drag?.pointId ?? null;

  const grid = useMemo(() => buildGrid(camera, size.width, size.height), [camera, size.width, size.height]);

  return (
    <div className="canvas-shell" ref={shellRef}>
      <svg
        ref={svgRef}
        width={size.width}
        height={size.height}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          if (dragSession?.moved) return;
          endInteraction();
          setHoverPoint(null);
        }}
        onDoubleClick={onDoubleClick}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
        style={{ cursor: tool === 'select' ? (hoverPoint ? 'grab' : 'default') : 'crosshair' }}
      >
        <rect x={0} y={0} width={size.width} height={size.height} fill="#fdfdfe" />
        {grid}

        {/* segments */}
        {renderDoc.segments.map((s) => {
          const a = findPoint(renderDoc, s.a);
          const b = findPoint(renderDoc, s.b);
          if (!a || !b) return null;
          const pa = toScreen(camera, a.x, a.y);
          const pb = toScreen(camera, b.x, b.y);
          const active = selectedSegments.includes(s.id);
          return (
            <line
              key={s.id}
              x1={pa.x}
              y1={pa.y}
              x2={pb.x}
              y2={pb.y}
              stroke={active ? '#1d4ed8' : '#0f172a'}
              strokeWidth={active ? 3.2 : 2.2}
              strokeLinecap="round"
            />
          );
        })}

        {/* dimensions */}
        <g>{renderDimensions(renderDoc, camera, highlightSet, props.hoverConstraint)}</g>

        {/* drag ghost / pointer requirement */}
        {drag && drag.pointer && dragPoint && (
          <DragGhost doc={renderDoc} camera={camera} pointId={dragPoint} pointer={drag.pointer} blocked={drag.blocked} />
        )}

        {/* points */}
        {renderDoc.points.map((p) => {
          const pos = toScreen(camera, p.x, p.y);
          const selected = selectedPoints.includes(p.id);
          const hl = highlightPoints.has(p.id);
          const inDrag = dragPoint === p.id;
          const xFree = freedom.free.has(`${p.id}:x`);
          const yFree = freedom.free.has(`${p.id}:y`);
          const free = xFree || yFree;
          const fill = inDrag ? '#ede9fe' : selected ? '#dbeafe' : hl ? '#ffedd5' : free ? '#ffffff' : '#dcfce7';
          const stroke = inDrag ? '#6d28d9' : selected ? '#1d4ed8' : hl ? '#c2410c' : free ? '#2563eb' : '#047857';
          const r = inDrag || selected ? 6.5 : 5.5;
          return (
            <g key={p.id} data-point={p.id}>
              <circle
                cx={pos.x}
                cy={pos.y}
                r={r}
                fill={fill}
                stroke={stroke}
                strokeWidth={2}
              />
              {hoverPoint === p.id && <circle cx={pos.x} cy={pos.y} r={r + 5} fill="none" stroke={stroke} opacity={0.35} strokeWidth={1.5} />}
              <text x={pos.x + 8} y={pos.y - 8} fontSize={11.5} fill="#1e293b" style={{ pointerEvents: 'none' }}>
                {p.name}
              </text>
            </g>
          );
        })}

        {props.pendingSegmentFrom && (() => {
          const start = findPoint(renderDoc, props.pendingSegmentFrom);
          if (!start) return null;
          const pos = toScreen(camera, start.x, start.y);
          return <circle cx={pos.x} cy={pos.y} r={10} fill="none" stroke="#0e7490" strokeDasharray="3 3" strokeWidth={1.6} />;
        })()}

        {props.dimensionPicks.length > 0 && (() => {
          const ids = props.dimensionPicks.map((id) => findPoint(renderDoc, id)).filter(Boolean);
          const pts = ids.map((p) => toScreen(camera, p!.x, p!.y));
          return (
            <g>
              {pts.length > 1 && (
                <polyline points={pts.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#b45309" strokeDasharray="4 4" strokeWidth={1.5} />
              )}
              {pts.map((p, i) => (
                <circle key={i} cx={p.x} cy={p.y} r={9} fill="none" stroke="#b45309" strokeWidth={1.6} />
              ))}
            </g>
          );
        })()}
      </svg>
      {doc.points.length === 0 && (
        <div className="canvas-empty">画布为空 · 选择「点」工具在网格上单击创建点，或用右侧「示例」载入验收矩形</div>
      )}
    </div>
  );
}

function DragGhost(props: { doc: SketchDoc; camera: Camera; pointId: string; pointer: ScreenPoint; blocked: boolean }) {
  const { doc, camera, pointId, pointer, blocked } = props;
  const p = findPoint(doc, pointId);
  if (!p) return null;
  const pos = toScreen(camera, p.x, p.y);
  const color = blocked ? '#b91c1c' : '#6d28d9';
  return (
    <g pointerEvents="none">
      <line x1={pos.x} y1={pos.y} x2={pointer.x} y2={pointer.y} stroke={color} strokeDasharray="4 4" strokeWidth={1.4} opacity={0.8} />
      <circle cx={pointer.x} cy={pointer.y} r={6} fill="none" stroke={color} strokeWidth={1.8} />
      <circle cx={pointer.x} cy={pointer.y} r={2} fill={color} />
      <text x={pointer.x + 10} y={pointer.y - 9} fontSize={11} fill={color}>
        {blocked ? '不相容 · 保留原形' : '拖动目标'}
      </text>
    </g>
  );
}

function distanceToSegment(px: number, py: number, a: ScreenPoint, b: ScreenPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - a.x, py - a.y);
  let t = ((px - a.x) * dx + (py - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function buildGrid(camera: Camera, width: number, height: number): React.ReactNode {
  const stepWorld = niceStep(camera.scale);
  const startX = Math.floor(camera.originX / stepWorld) * stepWorld;
  const endX = camera.originX + width * camera.scale;
  const topY = camera.originY;
  const bottomY = camera.originY - height * camera.scale;
  const lines: React.ReactNode[] = [];
  let i = 0;
  for (let wx = startX; wx <= endX + stepWorld; wx += stepWorld) {
    const sx = (wx - camera.originX) / camera.scale;
    const isAxis = Math.abs(wx) < 1e-9;
    lines.push(
      <line key={`v${i++}`} x1={sx} y1={0} x2={sx} y2={height} stroke={isAxis ? '#94a3b8' : '#eef2f7'} strokeWidth={isAxis ? 1.4 : 1} />,
    );
  }
  const startY = Math.floor(bottomY / stepWorld) * stepWorld;
  for (let wy = startY; wy <= topY + stepWorld; wy += stepWorld) {
    const sy = (camera.originY - wy) / camera.scale;
    const isAxis = Math.abs(wy) < 1e-9;
    lines.push(
      <line key={`h${i++}`} x1={0} y1={sy} x2={width} y2={sy} stroke={isAxis ? '#94a3b8' : '#eef2f7'} strokeWidth={isAxis ? 1.4 : 1} />,
    );
  }
  return <g>{lines}</g>;
}

function niceStep(scale: number): number {
  const targetPx = 48;
  const raw = targetPx * scale;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const candidates = [1, 2, 2.5, 5, 10].map((m) => m * pow);
  return candidates.find((c) => c >= raw) ?? candidates[candidates.length - 1];
}

function renderDimensions(
  doc: SketchDoc,
  camera: Camera,
  highlight: Set<string>,
  hover: string | null,
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let offsetIndex = 0;
  for (const c of doc.constraints) {
    const pts = constraintPoints(c)
      .map((id) => findPoint(doc, id))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));
    if (pts.length < 2) {
      if (c.kind === 'fixed' && pts.length === 1) {
        const pos = toScreen(camera, pts[0].x, pts[0].y);
        out.push(
          <g key={c.id} pointerEvents="none">
            <rect x={pos.x - 9} y={pos.y - 9} width={18} height={18} fill="none" stroke="#b45309" strokeDasharray="2 2" strokeWidth={1.2} />
          </g>,
        );
      }
      continue;
    }
    const active = highlight.has(c.id) || hover === c.id;
    const stroke = active ? '#b45309' : '#94a3b8';
    const offset = 24 + (offsetIndex % 3) * 15;
    offsetIndex += 1;
    if (c.kind === 'horiz') {
      const a = toScreen(camera, pts[0].x, pts[0].y);
      const b = toScreen(camera, pts[1].x, pts[1].y);
      const level = Math.min(a.y, b.y) - offset;
      out.push(
        <g key={c.id} pointerEvents="none" opacity={active ? 1 : 0.85}>
          <line x1={a.x} y1={a.y} x2={a.x} y2={level} stroke={stroke} strokeDasharray="2 3" strokeWidth={1} />
          <line x1={b.x} y1={b.y} x2={b.x} y2={level} stroke={stroke} strokeDasharray="2 3" strokeWidth={1} />
          <line x1={a.x} y1={level} x2={b.x} y2={level} stroke={stroke} strokeWidth={active ? 2 : 1.3} />
          <text x={(a.x + b.x) / 2} y={level - 5} fontSize={11} textAnchor="middle" fill={active ? '#92400e' : '#475569'} fontWeight={active ? 700 : 500}>
            {c.id} {c.delta.toDisplay()}
          </text>
        </g>,
      );
    } else if (c.kind === 'vert') {
      const a = toScreen(camera, pts[0].x, pts[0].y);
      const b = toScreen(camera, pts[1].x, pts[1].y);
      const level = Math.max(a.x, b.x) + offset;
      out.push(
        <g key={c.id} pointerEvents="none" opacity={active ? 1 : 0.85}>
          <line x1={a.x} y1={a.y} x2={level} y2={a.y} stroke={stroke} strokeDasharray="2 3" strokeWidth={1} />
          <line x1={b.x} y1={b.y} x2={level} y2={b.y} stroke={stroke} strokeDasharray="2 3" strokeWidth={1} />
          <line x1={level} y1={a.y} x2={level} y2={b.y} stroke={stroke} strokeWidth={active ? 2 : 1.3} />
          <text x={level + 5} y={(a.y + b.y) / 2} fontSize={11} fill={active ? '#92400e' : '#475569'} fontWeight={active ? 700 : 500} transform={`rotate(-90 ${level + 5} ${(a.y + b.y) / 2})`} textAnchor="middle">
            {c.id} {c.delta.toDisplay()}
          </text>
        </g>,
      );
    } else if (c.kind === 'sameX' || c.kind === 'sameY') {
      const a = toScreen(camera, pts[0].x, pts[0].y);
      const b = toScreen(camera, pts[1].x, pts[1].y);
      out.push(
        <g key={c.id} pointerEvents="none">
          <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={active ? '#b45309' : '#0e7490'} strokeDasharray="5 4" strokeWidth={active ? 1.8 : 1.1} opacity={active ? 0.95 : 0.5} />
          {active && (
            <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 5} fontSize={10.5} textAnchor="middle" fill="#155e75">
              {c.id} {c.kind === 'sameX' ? '同X' : '同Y'}
            </text>
          )}
        </g>,
      );
    } else if (c.kind === 'equalDiff') {
      const p0 = toScreen(camera, pts[0].x, pts[0].y);
      const p1 = toScreen(camera, pts[1].x, pts[1].y);
      const p2 = toScreen(camera, pts[2].x, pts[2].y);
      const p3 = toScreen(camera, pts[3].x, pts[3].y);
      const m1 = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
      const m2 = { x: (p2.x + p3.x) / 2, y: (p2.y + p3.y) / 2 };
      out.push(
        <g key={c.id} pointerEvents="none">
          <line x1={m1.x} y1={m1.y} x2={m2.x} y2={m2.y} stroke={active ? '#b45309' : '#7c3aed'} strokeDasharray="2 5" strokeWidth={active ? 1.8 : 1.2} opacity={active ? 0.95 : 0.6} />
          <circle cx={m1.x} cy={m1.y} r={4} fill="none" stroke={active ? '#b45309' : '#7c3aed'} strokeWidth={1.3} />
          <circle cx={m2.x} cy={m2.y} r={4} fill="none" stroke={active ? '#b45309' : '#7c3aed'} strokeWidth={1.3} />
          {active && (
            <text x={(m1.x + m2.x) / 2} y={(m1.y + m2.y) / 2 - 6} fontSize={10.5} textAnchor="middle" fill="#5b21b6">
              {c.id} 等差
            </text>
          )}
        </g>,
      );
    }
  }
  return out;
}
