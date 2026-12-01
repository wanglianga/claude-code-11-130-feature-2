import { Frac } from './fraction';
import { AssemblyDoc, AssemblyRelease, instanceVersion } from './assembly';
import { serializeAssembly } from './assemblySerialize';
import { serializeDoc } from './serialize';

/**
 * Assembly SVG export. Each instance is drawn from its frozen local shape
 * translated by (tx, ty). Every instance is labelled with its number, template
 * version and parameter values; every interface point is marked. A separate
 * per-part local project bundle is embedded in <metadata> so the assembly can
 * be traced back to its individual engineering parts.
 */

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const num = (v: Frac) => Number(v.n) / Number(v.d);

interface WorldPoint {
  x: number;
  y: number;
}

interface WorldBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function worldBoxes(doc: AssemblyDoc): WorldBox[] {
  const boxes: WorldBox[] = [];
  for (const inst of doc.instances) {
    const version = instanceVersion(doc, inst);
    if (!version) continue;
    const pts = Object.values(version.summary.local).map((p) => ({
      x: num(p.x) + num(inst.tx),
      y: num(p.y) + num(inst.ty),
    }));
    if (!pts.length) continue;
    boxes.push({
      minX: Math.min(...pts.map((p) => p.x)),
      maxX: Math.max(...pts.map((p) => p.x)),
      minY: Math.min(...pts.map((p) => p.y)),
      maxY: Math.max(...pts.map((p) => p.y)),
    });
  }
  return boxes;
}

const DRAW_W = 900;
const DRAW_H = 640;
const PAD = 120;

interface View {
  toPx: (p: WorldPoint) => { x: number; y: number };
  scale: number;
}

function buildView(doc: AssemblyDoc): View {
  const boxes = worldBoxes(doc);
  if (!boxes.length) {
    return { toPx: (p) => ({ x: 450 + p.x, y: 320 - p.y }), scale: 1 };
  }
  const minX = Math.min(...boxes.map((b) => b.minX));
  const maxX = Math.max(...boxes.map((b) => b.maxX));
  const minY = Math.min(...boxes.map((b) => b.minY));
  const maxY = Math.max(...boxes.map((b) => b.maxY));
  const spanX = Math.max(maxX - minX, 4);
  const spanY = Math.max(maxY - minY, 4);
  const scale = Math.max(6, Math.min((DRAW_W - 2 * PAD) / spanX, (DRAW_H - 2 * PAD) / spanY, 80));
  const usedW = spanX * scale;
  const usedH = spanY * scale;
  const originX = (DRAW_W - usedW) / 2 - minX * scale;
  const originY = (DRAW_H + usedH) / 2 + minY * scale;
  return {
    toPx: (p) => ({ x: originX + p.x * scale, y: originY - p.y * scale }),
    scale,
  };
}

export interface AssemblyExportOptions {
  title?: string;
  timestamp?: string;
  includeRelease?: number;
}

export interface PartLocalProject {
  instance: string;
  template: string;
  version: string;
  project: ReturnType<typeof serializeDoc>;
}

/** Snapshot of each instance's own local engineering project. */
export function partLocalProjects(doc: AssemblyDoc): PartLocalProject[] {
  const out: PartLocalProject[] = [];
  for (const inst of doc.instances) {
    const template = doc.templates.find((t) => t.id === inst.templateId);
    const version = instanceVersion(doc, inst);
    if (!template || !version) continue;
    out.push({
      instance: inst.name,
      template: template.name,
      version: `V${version.version}`,
      project: serializeDoc(version.doc),
    });
  }
  return out;
}

export function exportAssemblySvg(doc: AssemblyDoc, options: AssemblyExportOptions = {}): string {
  const view = buildView(doc);
  const sidebarW = 380;
  const totalW = DRAW_W + sidebarW;
  const totalH = Math.max(DRAW_H, 640);
  const ts = options.timestamp ?? new Date().toISOString();
  const title = options.title ?? doc.name;

  const instanceGraphics: string[] = [];
  const interfaceGraphics: string[] = [];
  const rows: string[] = [];

  doc.instances.forEach((inst) => {
    const template = doc.templates.find((t) => t.id === inst.templateId);
    const version = instanceVersion(doc, inst);
    if (!template || !version) {
      instanceGraphics.push(
        `<g class="instance-missing"><text x="24" y="70" font-size="11" fill="#b91c1c">实例 ${escapeXml(inst.name)} 缺少模板/版本</text></g>`,
      );
      return;
    }
    // Outline: the convex hull of the frozen local points, translated. For the
    // rectangular plate this is exactly the rectangle; generally it traces the
    // placed part without assuming a shape.
    const local = Object.entries(version.summary.local).map(([id, p]) => ({ id, x: num(p.x), y: num(p.y) }));
    const world = local.map((p) => ({ id: p.id, x: p.x + num(inst.tx), y: p.y + num(inst.ty) }));
    const hull = convexHull(world);
    const poly = hull.map((p) => view.toPx(p)).map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
    const centroid = view.toPx({
      x: world.reduce((a, p) => a + p.x, 0) / Math.max(world.length, 1),
      y: world.reduce((a, p) => a + p.y, 0) / Math.max(world.length, 1),
    });
    // Segments drawn from the version's solved doc for interior lines.
    const segs = version.doc.segments
      .map((s) => {
        const a = version.summary.local[s.a];
        const b = version.summary.local[s.b];
        if (!a || !b) return '';
        const pa = view.toPx({ x: num(a.x) + num(inst.tx), y: num(a.y) + num(inst.ty) });
        const pb = view.toPx({ x: num(b.x) + num(inst.tx), y: num(b.y) + num(inst.ty) });
        return `<line x1="${pa.x.toFixed(2)}" y1="${pa.y.toFixed(2)}" x2="${pb.x.toFixed(2)}" y2="${pb.y.toFixed(2)}" stroke="#0f172a" stroke-width="2"/>`;
      })
      .join('\n');
    instanceGraphics.push(
      `<g class="instance" data-instance="${escapeXml(inst.id)}">
        <polygon points="${poly}" fill="rgba(29,78,216,0.05)" stroke="#1d4ed8" stroke-width="1.4"/>
        ${segs}
        <circle cx="${centroid.x.toFixed(2)}" cy="${centroid.y.toFixed(2)}" r="12" fill="#1d4ed8"/>
        <text x="${centroid.x.toFixed(2)}" y="${(centroid.y + 4).toFixed(2)}" text-anchor="middle" font-size="11" fill="#ffffff" font-weight="700">${escapeXml(inst.id)}</text>
        <text x="${centroid.x.toFixed(2)}" y="${(centroid.y - 16).toFixed(2)}" text-anchor="middle" font-size="10" fill="#1e3a8a">${escapeXml(inst.name)} · ${escapeXml(template.name)} V${version.version}</text>
      </g>`,
    );
    // Interface markers: full coordinate, crossed square + name.
    for (const iface of version.summary.interfaces) {
      const w = { x: num(iface.x) + num(inst.tx), y: num(iface.y) + num(inst.ty) };
      const p = view.toPx(w);
      interfaceGraphics.push(
        `<g class="interface" data-instance="${escapeXml(inst.id)}" data-iface="${escapeXml(iface.name)}">
          <rect x="${(p.x - 6).toFixed(2)}" y="${(p.y - 6).toFixed(2)}" width="12" height="12" fill="none" stroke="#b45309" stroke-width="1.6"/>
          <line x1="${(p.x - 6).toFixed(2)}" y1="${(p.y - 6).toFixed(2)}" x2="${(p.x + 6).toFixed(2)}" y2="${(p.y + 6).toFixed(2)}" stroke="#b45309" stroke-width="1.2"/>
          <line x1="${(p.x + 6).toFixed(2)}" y1="${(p.y - 6).toFixed(2)}" x2="${(p.x - 6).toFixed(2)}" y2="${(p.y + 6).toFixed(2)}" stroke="#b45309" stroke-width="1.2"/>
          <text x="${(p.x + 9).toFixed(2)}" y="${(p.y - 9).toFixed(2)}" font-size="9.5" fill="#92400e">${escapeXml(inst.id)}·${escapeXml(iface.name)} (${escapeXml(iface.x.add(inst.tx).toDisplay())}, ${escapeXml(iface.y.add(inst.ty).toDisplay())})</text>
        </g>`,
      );
    }
    const params = Object.entries(inst.params)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
    rows.push(
      `<tr><td class="cid">${escapeXml(inst.id)}</td><td>${escapeXml(inst.name)}</td><td>${escapeXml(template.name)}</td><td class="val">V${version.version}</td><td>${escapeXml(params)}</td><td class="val">(${escapeXml(inst.tx.toDisplay())}, ${escapeXml(inst.ty.toDisplay())})</td></tr>`,
    );
  });

  const constraintRows = doc.constraints
    .map((c) => `<tr><td class="cid">${escapeXml(c.id)}</td><td>${escapeXml(describeForExport(doc, c))}</td></tr>`)
    .join('\n');

  const releases = options.includeRelease != null ? doc.releases[options.includeRelease] : doc.releases[doc.releases.length - 1];
  const releaseBlock = releases ? releaseNote(releases) : '<div class="rel-note">尚无发布稿</div>';

  const localProjects = partLocalProjects(doc);
  const metadata = escapeXml(
    JSON.stringify({
      generator: 'parametric-assembly',
      exportedAt: ts,
      instances: doc.instances.length,
      assembly: serializeAssembly(doc),
      localProjects,
    }),
  );

  const rowCount = doc.instances.length;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" font-family="'Noto Sans CJK SC','Microsoft YaHei',sans-serif">
  <metadata>${metadata}</metadata>
  <defs>
    <style>
      .sheet { fill: #ffffff; }
      .panel { fill: #f8fafc; }
      table { border-collapse: collapse; }
      td, th { padding: 3px 5px; font-size: 10.5px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
      th { text-align: left; color: #334155; }
      .cid { color: #1d4ed8; font-weight: 600; }
      .val { font-variant-numeric: tabular-nums; white-space: nowrap; }
    </style>
  </defs>
  <rect class="sheet" x="0" y="0" width="${totalW}" height="${totalH}"/>
  <g id="assembly-drawing">
    <text x="24" y="34" font-size="18" font-weight="700" fill="#0f172a">${escapeXml(title)}</text>
    <text x="24" y="54" font-size="11" fill="#64748b">装配视图 · 导出于 ${escapeXml(ts)} · 实例 ${rowCount} · 装配约束 ${doc.constraints.length}</text>
    ${instanceGraphics.join('\n')}
    ${interfaceGraphics.join('\n')}
  </g>
  <g id="assembly-panel" transform="translate(${DRAW_W}, 0)">
    <rect class="panel" x="0" y="0" width="${sidebarW}" height="${totalH}"/>
    <text x="18" y="32" font-size="15" font-weight="700" fill="#0f172a">实例清单</text>
    <text x="18" y="50" font-size="11" fill="#475569">编号 · 名称 · 模板 · 版本 · 参数 · 平移</text>
    <foreignObject x="12" y="60" width="${sidebarW - 24}" height="${Math.min(260, 40 + rowCount * 20)}">
      <div xmlns="http://www.w3.org/1999/xhtml">
        <table>
          <thead><tr><th>编号</th><th>名称</th><th>模板</th><th>版本</th><th>参数</th><th>平移</th></tr></thead>
          <tbody>${rows.join('\n') || '<tr><td colspan="6">无实例</td></tr>'}</tbody>
        </table>
      </div>
    </foreignObject>
    <text x="18" y="${340}" font-size="14" font-weight="700" fill="#0f172a">装配约束</text>
    <foreignObject x="12" y="350" width="${sidebarW - 24}" height="${Math.min(150, 30 + doc.constraints.length * 22)}">
      <div xmlns="http://www.w3.org/1999/xhtml">
        <table>
          <thead><tr><th>编号</th><th>约束</th></th></tr></thead>
          <tbody>${constraintRows || '<tr><td colspan="2">无装配约束</td></tr>'}</tbody>
        </table>
      </div>
    </foreignObject>
    <text x="18" y="${520}" font-size="14" font-weight="700" fill="#0f172a">发布稿快照</text>
    <foreignObject x="12" y="530" width="${sidebarW - 24}" height="${totalH - 545}">
      <div xmlns="http://www.w3.org/1999/xhtml">${releaseBlock}</div>
    </foreignObject>
  </g>
</svg>
`;
}

function releaseNote(release: AssemblyRelease): string {
  const origins = release.instances
    .map((i) => {
      const o = i.local[i.interfaces.find((f) => f.name === '原点')?.pointId ?? i.interfaces[0]?.pointId ?? ''];
      const pos = o ? `(${o.x.add(i.tx).toDisplay()}, ${o.y.add(i.ty).toDisplay()})` : '?';
      return `<li>${escapeXml(i.id)} ${escapeXml(i.name)} · ${escapeXml(i.templateName)} V${i.version} · 原点 ${escapeXml(pos)}</li>`;
    })
    .join('');
  return `<div class="rel-note"><div><b>${escapeXml(release.label)}</b>（${escapeXml(release.method)} 法，${escapeXml(release.at)}）</div><ul>${origins}</ul></div>`;
}

function describeForExport(doc: AssemblyDoc, c: AssemblyDoc['constraints'][number]): string {
  const nm = (id: string) => doc.instances.find((i) => i.id === id)?.name ?? id;
  switch (c.kind) {
    case 'pin':
      return `固定 ${nm(c.instance)} 平移 (${c.tx.toDisplay()}, ${c.ty.toDisplay()})`;
    case 'sameX':
      return `${nm(c.a.instance)}.${c.a.iface} ≈ ${nm(c.b.instance)}.${c.b.iface} (X)`;
    case 'sameY':
      return `${nm(c.a.instance)}.${c.a.iface} ≈ ${nm(c.b.instance)}.${c.b.iface} (Y)`;
    case 'horiz':
      return `${nm(c.b.instance)}.${c.b.iface} 在 ${nm(c.a.instance)}.${c.a.iface} 右方 ${c.delta.toDisplay()}`;
    case 'vert':
      return `${nm(c.b.instance)}.${c.b.iface} 在 ${nm(c.a.instance)}.${c.a.iface} 上方 ${c.delta.toDisplay()}`;
    default:
      return '';
  }
}

/** Monotone-chain convex hull of 2D points (floating point, display only). */
function convexHull(points: Array<{ id: string; x: number; y: number }>): WorldPoint[] {
  if (points.length <= 2) return points.map((p) => ({ x: p.x, y: p.y }));
  const pts = points.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o: WorldPoint, a: WorldPoint, b: WorldPoint) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: WorldPoint[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push({ x: p.x, y: p.y });
  }
  const upper: WorldPoint[] = [];
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push({ x: p.x, y: p.y });
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}
