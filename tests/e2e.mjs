/**
 * Browser acceptance run against the real built app (headless Chromium via
 * Playwright). Not part of `npm test`; invoked with `npm run test:e2e`.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Playwright is an optional extra for this browser run: `npm i -D playwright`
// (and `npx playwright install chromium`) before invoking `npm run test:e2e`.
let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.error('缺少可选依赖 playwright。先运行：npm i -D playwright && npx playwright install chromium');
  process.exit(2);
}

const PORT = 4291;
const exe =
  process.env.CHROME_PATH ||
  (existsSync('/tmp/hs/chrome-linux/headless_shell') ? '/tmp/hs/chrome-linux/headless_shell' : undefined);
if (!exe) {
  console.error('未找到 Chromium：请设置 CHROME_PATH。');
  process.exit(2);
}
// Playwright resolves its own bundled browser; CHROME_PATH is only for the
// container-specific headless shell used while developing this task.
if (process.env.LD_LIBRARY_PATH && exe.startsWith('/tmp/hs')) {
  process.env.LD_LIBRARY_PATH = `/tmp/sysroot/usr/lib/x86_64-linux-gnu:/tmp/sysroot/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH}`;
}
const chromeLaunch = {
  // Only pin a binary for this container's headless shell; otherwise let
  // Playwright pick its own installed Chromium.
  ...(existsSync('/tmp/hs/chrome-linux/headless_shell') ? { executablePath: exe } : {}),
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
};

function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const res = await fetch(url);
        if (res.ok) return resolve();
      } catch {
        /* not ready */
      }
      if (Date.now() - start > timeoutMs) return reject(new Error(`服务器未在 ${timeoutMs}ms 内就绪`));
      setTimeout(tick, 200);
    };
    tick();
  });
}

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--host', '127.0.0.1'], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe'],
  env: process.env,
});
server.stderr.on('data', (d) => process.stderr.write(d));

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

try {
  await waitForServer(`http://127.0.0.1:${PORT}/`);
  const browser = await chromium.launch(chromeLaunch);
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1500, height: 940 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`console: ${msg.text()}`);
  });

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' });
  // The app now opens on the assembly tab; switch to the single-part sketch
  // editor for the original sketch acceptance checks.
  const sketchTab = page.getByRole('button', { name: '单件草图' });
  if (await sketchTab.count()) await sketchTab.click();
  await page.waitForSelector('.canvas-shell svg');
  check('应用加载并渲染画布', true);

  // Acceptance panel must report all steps passing.
  const accepts = await page.locator('.accept-step').all();
  check('验收自检面板包含 5 步', accepts.length === 5, `${accepts.length} 步`);
  const failCount = await page.locator('.accept-step.fail').count();
  check('验收自检全部通过', failCount === 0, `${failCount} 个失败`);
  for (const step of accepts) {
    const text = (await step.innerText()).replace(/\s+/g, ' ');
    console.log('  · ' + text.slice(0, 150));
  }

  // Point list shows the four rectangle corners.
  const pointNames = await page.locator('.side-section:has(h2:text("点")) .item .mono').allInnerTexts();
  check('点列表显示 A/B/C/D', ['A', 'B', 'C', 'D'].every((n) => pointNames.includes(n)), pointNames.join(','));

  // Drag C to (4,5): exercise the real pointer path.
  const svg = page.locator('.canvas-shell svg');
  const box = await svg.boundingBox();
  const cameras = await page.evaluate(() => null);
  void cameras;
  // Convert sketch->screen using the same projection exported by the app via data attributes.
  const pos = await page.evaluate(() => {
    const win = window;
    return win.__sketchProjection ?? null;
  });
  void pos;
  // Instead of probing internals, drive the drag by locating the rendered
  // point circles by their label text and using bounding boxes.
  async function circleFor(name) {
    return page.locator(`g[data-point="${name}"] circle`).first();
  }
  const cCircle = await circleFor('C');
  const dCircle = await circleFor('D');
  const cBox = await cCircle.boundingBox();
  const dBoxBefore = await dCircle.boundingBox();
  const scaleInfo = await page.evaluate(() => {
    const el = document.querySelector('svg');
    return { w: el.clientWidth, h: el.clientHeight };
  });
  check('画布尺寸可用', scaleInfo.w > 100 && scaleInfo.h > 100, JSON.stringify(scaleInfo));
  // Drag toward a target 40px above C (= 5 units if 1 unit ~ 40px at fit).
  await page.mouse.move(cBox.x + cBox.width / 2, cBox.y + cBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(cBox.x + cBox.width / 2, cBox.y + cBox.height / 2 - 50, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const dBoxAfter = await (await circleFor('D')).boundingBox();
  check('拖动 C 后 D 在画布上随之移动', Math.abs(dBoxAfter.y - dBoxBefore.y) > 20, `Δy=${(dBoxAfter.y - dBoxBefore.y).toFixed(1)}px`);

  // Undo returns D to its start.
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  const dBoxUndone = await (await circleFor('D')).boundingBox();
  check('撤销拖动后 D 回到原位置', Math.abs(dBoxUndone.y - dBoxBefore.y) < 2, `Δy=${(dBoxUndone.y - dBoxBefore.y).toFixed(1)}px`);

  // Exact-rational drag of C to (4,5) via the inspector: D must follow to
  // (0,5), B stay at (4,0). This is the literal acceptance scenario.
  await page.locator('g[data-point="C"] circle').first().click();
  await page.waitForTimeout(150);
  const exactX = page.getByLabel('目标 X');
  const exactY = page.getByLabel('目标 Y');
  await exactX.fill('4');
  await exactY.fill('5');
  await page.locator('button:has-text("拖动")', { hasText: '拖动' }).filter({ hasText: /^拖动$/ }).click();
  await page.waitForTimeout(250);
  const ptText = async (name) => {
    const row = page.locator('.side-section .item', { has: page.locator(`.mono:text-is("${name}")`) }).first();
    return (await row.innerText()).replace(/\s+/g, ' ');
  };
  const cText = await ptText('C');
  const dText = await ptText('D');
  const bText = await ptText('B');
  check('精确拖动 C 到 (4,5)', cText.includes('(4, 5)'), cText);
  check('D 跟随到 (0,5)', dText.includes('(0, 5)'), dText);
  check('B 保持不变 (4,0)', bText.includes('(4, 0)'), bText);

  // Change dimension C6 (AB horizontal = 4) to 6; the rectangle width must
  // update while the top edge stays aligned with it.
  await page.locator('button:has-text("改尺寸")').first().click();
  await page.waitForTimeout(120);
  const dimInput = page.getByLabel('尺寸值');
  await dimInput.fill('6');
  await page.getByRole('button', { name: '应用' }).click();
  await page.waitForTimeout(250);
  const bAfterDim = await ptText('B');
  const cAfterDim = await ptText('C');
  check('改写尺寸 AB=6 后 B 跟随到 (6,0)', bAfterDim.includes('(6, 0)'), bAfterDim);
  check('改写尺寸后 C 跟随到 (6,5)', cAfterDim.includes('(6, 5)'), cAfterDim);
  // Undo restores width 4.
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  const bUndo = await ptText('B');
  check('撤销尺寸改写后 B 回 (4,0)', bUndo.includes('(4, 0)'), bUndo);

  // Add the AD vertical lock through the dimension tool, then confirm the
  // C→(4,5) exact drag is now rejected with the minimal witness.
  await page.locator('button', { hasText: /^尺寸$/ }).first().click();
  await page.selectOption('select[aria-label="约束类型"]', 'vert');
  const clickPt = async (n) => {
    const c = page.locator(`g[data-point="${n}"] circle`).first();
    const bb = await c.boundingBox();
    await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
  };
  await clickPt('A');
  await clickPt('D');
  await page.waitForTimeout(200);
  await page.locator('.modal input[type="text"]').first().fill('3');
  await page.locator('.modal').getByRole('button', { name: '添加约束' }).click();
  await page.waitForTimeout(300);
  const rowsAfterLock = await page.locator('.side-section:has(h2:text("硬约束")) .item').count();
  check('通过尺寸工具新增 AD 竖直差 3 约束', rowsAfterLock === 7, `${rowsAfterLock} 行`);
  await page.locator('button', { hasText: /^选择$/ }).first().click();
  await page.locator('g[data-point="C"] circle').first().click();
  await page.waitForTimeout(150);
  await page.getByLabel('目标 X').fill('4');
  await page.getByLabel('目标 Y').fill('5');
  await page.locator('button').filter({ hasText: /^拖动$/ }).click();
  await page.waitForTimeout(300);
  const cAfterReject = (await page.locator('.side-section .item', { has: page.locator('.mono:text-is("C")') }).first().innerText()).replace(/\s+/g, ' ');
  const bannerText = (await page.locator('.banner').allInnerTexts()).join(' | ');
  const witnessText = (await page.locator('.witness-box').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
  check('锁 AD=3 后精确拖动 C→(4,5) 被拒绝且保持原形', cAfterReject.includes('(4, 3)') && bannerText.includes('已保留原形'), cAfterReject);
  check('拒绝时指出含拖动条件与 AD 约束的不相容集合', witnessText.includes('本次拖动') && witnessText.includes('A→D 竖直差 3'), witnessText.slice(0, 80));

  // Export SVG validates the download.
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 10000 }),
    page.getByRole('button', { name: '导出 SVG' }).first().click(),
  ]);
  const dir = mkdtempSync(join(tmpdir(), 'sketch-'));
  const svgPath = join(dir, 'export.svg');
  await download.saveAs(svgPath);
  const { readFileSync } = await import('node:fs');
  const svgText = readFileSync(svgPath, 'utf8');
  check('导出 SVG 含尺寸说明与几何', svgText.includes('尺寸说明') && svgText.includes('<line') && svgText.includes('水平差 4'), `${svgText.length} 字节`);

  // Save to IndexedDB, reload, and confirm the project is restored.
  await page.getByRole('button', { name: /保存更改|已保存|保存中/ }).first().click();
  await page.waitForTimeout(600);
  await page.reload({ waitUntil: 'networkidle' });
  const sketchTab2 = page.getByRole('button', { name: '单件草图' });
  if (await sketchTab2.count()) await sketchTab2.click();
  await page.waitForSelector('.canvas-shell svg');
  check('sketch restored after refresh', true);
  await page.waitForTimeout(500);
  const restoredPoints = await page.locator('.side-section:has(h2:text("点")) .item .mono').allInnerTexts();
  check('刷新后从 IndexedDB 恢复工程', ['A', 'B', 'C', 'D'].every((n) => restoredPoints.includes(n)), restoredPoints.join(','));

  // Delete preview: open the dialog for point C and confirm it previews constraints.
  await page.getByRole('button', { name: '删除', exact: true }).nth(2).click();
  const modalTitle = await page.locator('.modal header h3').first().innerText();
  const listed = await page.locator('.modal .preview-list li').count();
  check('删除点前预览关联约束', modalTitle.includes('删除点') && listed > 0, `${listed} 项`);
  await page.getByRole('button', { name: '取消' }).first().click();

  check('无运行期 JS 错误', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

  await browser.close();
} catch (err) {
  console.error(err);
  results.push({ name: '运行异常', pass: false, detail: String(err) });
} finally {
  server.kill('SIGTERM');
}

const failed = results.filter((r) => !r.pass);
writeFileSync(join(process.cwd(), 'e2e-report.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
process.exit(failed.length === 0 ? 0 : 1);
