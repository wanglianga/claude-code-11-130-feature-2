import { Frac } from './fraction';
import { SketchDoc, constraintPoints, describeConstraint, findPoint } from './model';
import { analyzeFreedom } from './solver';
import { serializeDoc } from './serialize';

/**
 * Standalone SVG export. The drawing and the dimension table are generated
 * from one snapshot of the committed document, so the exported geometry can
 * never disagree with the exported dimensions.
 */

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

interface View {
  toPx: (x: Frac, y: Frac) => { x: number; y: number };
  scale: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
}

const DRAW_W = 820;
const DRAW_H = 620;
const PAD = 110;

function buildView(doc: SketchDoc): View {
  const number = (v: Frac) => Number(v.n) / Number(v.d);
  if (doc.points.length === 0) {
    return {
      toPx: (x, y) => ({ x: 400 + number(x), y: 300 - number(y) }),
      scale: 1,
      minX: 0,
      maxX: 0,
      minY: 0,
      maxY: 0,
      width: DRAW_W,
      height: DRAW_H,
    };
  }
  const xs = doc.points.map((p) => number(p.x));
  const ys = doc.points.map((p) => number(p.y));
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 2);
  const spanY = Math.max(maxY - minY, 2);
  const scale = Math.max(8, Math.min((DRAW_W - 2 * PAD) / spanX, (DRAW_H - 2 * PAD) / spanY, 70));
  const usedW = spanX * scale;
  const usedH = spanY * scale;
  const originX = (DRAW_W - usedW) / 2 - minX * scale;
  const originY = (DRAW_H + usedH) / 2 + minY * scale;
  const toPx = (x: Frac, y: Frac) => ({
    x: originX + number(x) * scale,
    y: originY - number(y) * scale,
  });
  return { toPx, scale, minX, maxX, minY, maxY, width: DRAW_W, height: DRAW_H };
}

function arrowMarker(id: string): string {
  return `<marker id="${id}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#1f2937"/></marker>`;
}

function dimensionGraphics(doc: SketchDoc, view: View): string {
  const parts: string[] = [];
  let offsetIndex = 0;
  for (const c of doc.constraints) {
    const points = constraintPoints(c)
      .map((id) => findPoint(doc, id))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));
    if (points.length < 2) continue;
    const offset = 26 + (offsetIndex % 3) * 16;
    offsetIndex += 1;
    if (c.kind === 'horiz') {
      const a = view.toPx(points[0].x, points[0].y);
      const b = view.toPx(points[1].x, points[1].y);
      const yLevel = Math.min(a.y, b.y) - offset;
      parts.push(
        `<g class="dim"><line x1="${a.x}" y1="${a.y}" x2="${a.x}" y2="${yLevel - 5}" stroke="#94a3b8" stroke-dasharray="3 3"/>` +
          `<line x1="${b.x}" y1="${b.y}" x2="${b.x}" y2="${yLevel - 5}" stroke="#94a3b8" stroke-dasharray="3 3"/>` +
          `<line x1="${a.x}" y1="${yLevel}" x2="${b.x}" y2="${yLevel}" stroke="#1f2937" marker-start="url(#arrow)" marker-end="url(#arrow)"/>` +
          `<text x="${(a.x + b.x) / 2}" y="${yLevel - 7}" text-anchor="middle" font-size="12" fill="#0f172a">${escapeXml(c.id)} ${escapeXml(c.delta.toDisplay())}</text></g>`,
      );
    } else if (c.kind === 'vert') {
      const a = view.toPx(points[0].x, points[0].y);
      const b = view.toPx(points[1].x, points[1].y);
      const xLevel = Math.max(a.x, b.x) + offset;
      parts.push(
        `<g class="dim"><line x1="${a.x}" y1="${a.y}" x2="${xLevel + 5}" y2="${a.y}" stroke="#94a3b8" stroke-dasharray="3 3"/>` +
          `<line x1="${b.x}" y1="${b.y}" x2="${xLevel + 5}" y2="${b.y}" stroke="#94a3b8" stroke-dasharray="3 3"/>` +
          `<line x1="${xLevel}" y1="${a.y}" x2="${xLevel}" y2="${b.y}" stroke="#1f2937" marker-start="url(#arrow)" marker-end="url(#arrow)"/>` +
          `<text x="${xLevel + 6}" y="${(a.y + b.y) / 2}" font-size="12" fill="#0f172a" transform="rotate(-90 ${xLevel + 6} ${(a.y + b.y) / 2})" text-anchor="middle">${escapeXml(c.id)} ${escapeXml(c.delta.toDisplay())}</text></g>`,
      );
    } else if (c.kind === 'fixed') {
      const a = view.toPx(points[0].x, points[0].y);
      parts.push(
        `<g class="dim"><line x1="${a.x - 14}" y1="${a.y}" x2="${a.x + 14}" y2="${a.y}" stroke="#b45309"/>` +
          `<line x1="${a.x}" y1="${a.y - 14}" x2="${a.x}" y2="${a.y + 14}" stroke="#b45309"/>` +
          `<text x="${a.x + 10}" y="${a.y + 22}" font-size="12" fill="#7c2d12">${escapeXml(c.id)} 固定</text></g>`,
      );
    } else if (c.kind === 'sameX' || c.kind === 'sameY') {
      const a = view.toPx(points[0].x, points[0].y);
      const b = view.toPx(points[1].x, points[1].y);
      parts.push(
        `<g class="dim"><line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#0e7490" stroke-dasharray="6 4" opacity="0.7"/>` +
          `<text x="${(a.x + b.x) / 2}" y="${(a.y + b.y) / 2 - 6}" text-anchor="middle" font-size="11" fill="#155e75">${escapeXml(c.id)} ${c.kind === 'sameX' ? '同X' : '同Y'}</text></g>`,
      );
    } else if (c.kind === 'equalDiff') {
      const all = points;
      const first = view.toPx(all[0].x, all[0].y);
      const second = view.toPx(all[1].x, all[1].y);
      const third = view.toPx(all[2].x, all[2].y);
      const fourth = view.toPx(all[3].x, all[3].y);
      const mid1 = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const mid2 = { x: (third.x + fourth.x) / 2, y: (third.y + fourth.y) / 2 };
      parts.push(
        `<g class="dim"><line x1="${mid1.x}" y1="${mid1.y}" x2="${mid2.x}" y2="${mid2.y}" stroke="#7c3aed" stroke-dasharray="2 5"/>` +
          `<circle cx="${mid1.x}" cy="${mid1.y}" r="4" fill="none" stroke="#7c3aed"/>` +
          `<circle cx="${mid2.x}" cy="${mid2.y}" r="4" fill="none" stroke="#7c3aed"/>` +
          `<text x="${(mid1.x + mid2.x) / 2}" y="${(mid1.y + mid2.y) / 2 - 6}" text-anchor="middle" font-size="11" fill="#5b21b6">${escapeXml(c.id)} 等差</text></g>`,
      );
    }
  }
  return parts.join('\n');
}

export interface ExportOptions {
  includePoints?: boolean;
  title?: string;
  timestamp?: string;
}

export function exportSketchSvg(doc: SketchDoc, options: ExportOptions = {}): string {
  const view = buildView(doc);
  const freedom = analyzeFreedom(doc);
  const sidebarW = 360;
  const totalW = view.width + sidebarW;
  const totalH = Math.max(view.height, 620);
  const ts = options.timestamp ?? new Date().toISOString();
  const title = options.title ?? doc.name;

  const segmentGraphics = doc.segments
    .map((s) => {
      const a = findPoint(doc, s.a);
      const b = findPoint(doc, s.b);
      if (!a || !b) return '';
      const pa = view.toPx(a.x, a.y);
      const pb = view.toPx(b.x, b.y);
      return `<line x1="${pa.x}" y1="${pa.y}" x2="${pb.x}" y2="${pb.y}" stroke="#0f172a" stroke-width="2.2" stroke-linecap="round"/>`;
    })
    .join('\n');

  const pointGraphics = (options.includePoints ?? true)
    ? doc.points
        .map((p) => {
          const pos = view.toPx(p.x, p.y);
          return (
            `<g class="point"><circle cx="${pos.x}" cy="${pos.y}" r="4" fill="#ffffff" stroke="#1d4ed8" stroke-width="2"/>` +
            `<text x="${pos.x + 7}" y="${pos.y - 7}" font-size="12" fill="#1e3a8a">${escapeXml(p.name)} (${escapeXml(p.x.toDisplay())}, ${escapeXml(p.y.toDisplay())})</text></g>`
          );
        })
        .join('\n')
    : '';

  const dimensions = doc.constraints
    .map((c) => {
      const value =
        c.kind === 'horiz' || c.kind === 'vert'
          ? c.delta.toDisplay()
          : c.kind === 'fixed'
            ? `(${c.x.toDisplay()}, ${c.y.toDisplay()})`
            : '—';
      return `<tr><td class="cid">${escapeXml(c.id)}</td><td>${escapeXml(describeConstraint(doc, c))}</td><td class="val">${escapeXml(value)}</td></tr>`;
    })
    .join('\n');

  const pointRows = doc.points
    .map((p) => {
      const xState = freedom.determined.has(`${p.id}:x`) ? '定' : '自由';
      const yState = freedom.determined.has(`${p.id}:y`) ? '定' : '自由';
      return `<tr><td class="cid">${escapeXml(p.name)}</td><td class="val">${escapeXml(p.x.toDisplay())}</td><td class="val">${escapeXml(p.y.toDisplay())}</td><td>${xState} / ${yState}</td></tr>`;
    })
    .join('\n');

  const stateText =
    freedom.degreesOfFreedom === 0
      ? '全部坐标已由硬约束确定'
      : `仍余 ${freedom.degreesOfFreedom} 个自由度（${freedom.free.size} 个自由坐标）`;
  const metadata = escapeXml(
    JSON.stringify({
      generator: 'parametric-sketchpad',
      exportedAt: ts,
      dof: freedom.degreesOfFreedom,
      project: serializeDoc(doc),
    }),
  );

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" font-family="'Noto Sans CJK SC','Microsoft YaHei',sans-serif">
  <metadata>${metadata}</metadata>
  <defs>
    ${arrowMarker('arrow')}
    <style>
      .sheet { fill: #ffffff; }
      .panel { fill: #f8fafc; }
      .dim text { font-weight: 500; }
      table { border-collapse: collapse; }
      td, th { padding: 3px 5px; font-size: 11px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
      th { text-align: left; color: #334155; }
      .cid { color: #1d4ed8; font-weight: 600; }
      .val { font-variant-numeric: tabular-nums; white-space: nowrap; }
    </style>
  </defs>
  <rect class="sheet" x="0" y="0" width="${totalW}" height="${totalH}"/>
  <g id="drawing">
    <text x="24" y="34" font-size="18" font-weight="700" fill="#0f172a">${escapeXml(title)}</text>
    <text x="24" y="54" font-size="11" fill="#64748b">参数草图 · 导出时间 ${escapeXml(ts)} · ${escapeXml(stateText)}</text>
    ${segmentGraphics}
    ${pointGraphics}
    ${dimensionGraphics(doc, view)}
  </g>
  <g id="dimension-table" transform="translate(${view.width}, 0)">
    <rect class="panel" x="0" y="0" width="${sidebarW}" height="${totalH}"/>
    <text x="18" y="34" font-size="15" font-weight="700" fill="#0f172a">尺寸说明</text>
    <text x="18" y="55" font-size="11" fill="#475569">工程：${escapeXml(doc.name)}</text>
    <text x="18" y="71" font-size="11" fill="#475569">自由度：${freedom.degreesOfFreedom}　点：${doc.points.length}　线段：${doc.segments.length}　硬约束：${doc.constraints.length}</text>
    <foreignObject x="12" y="84" width="${sidebarW - 24}" height="${Math.min(260, 30 + doc.constraints.length * 34)}">
      <div xmlns="http://www.w3.org/1999/xhtml">
        <table>
          <thead><tr><th>编号</th><th>约束</th><th>值</th></tr></thead>
          <tbody>${dimensions || '<tr><td colspan="3">无约束</td></tr>'}</tbody>
        </table>
      </div>
    </foreignObject>
    <text x="18" y="${320}" font-size="14" font-weight="700" fill="#0f172a">点坐标（精确有理数）</text>
    <foreignObject x="12" y="332" width="${sidebarW - 24}" height="${totalH - 360}">
      <div xmlns="http://www.w3.org/1999/xhtml">
        <table>
          <thead><tr><th>点</th><th>X</th><th>Y</th><th>自由状态</th></tr></thead>
          <tbody>${pointRows || '<tr><td colspan="4">无点</td></tr>'}</tbody>
        </table>
      </div>
    </foreignObject>
  </g>
</svg>
`;
}
