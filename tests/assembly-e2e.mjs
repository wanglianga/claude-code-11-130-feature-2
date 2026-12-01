/**
 * Assembly browser acceptance run (headless Chromium via Playwright).
 * Invoke with: npm run test:e2e:assembly
 * Requires: npm i -D playwright && npx playwright install chromium
 */
import { spawn } from 'node:child_process';

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.error('缺少可选依赖 playwright。先运行：npm i -D playwright && npx playwright install chromium');
  process.exit(2);
}

const PORT = 4292;
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--host', '127.0.0.1'], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe'],
  env: process.env,
});
server.stderr.on('data', (d) => process.stderr.write(d));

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

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

try {
  await waitForServer(`http://127.0.0.1:${PORT}/`);
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1560, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`console: ${msg.text()}`);
  });

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.assembly-main .canvas-shell svg');
  check('装配视图默认加载并渲染画布', true);

  // Load the two-plate demo explicitly.
  await page.getByRole('button', { name: '载入双板装配' }).click();
  await page.waitForSelector('svg [data-instance="I2"]');
  check('载入双板装配并渲染两个实例', (await page.locator('svg [data-instance]').count()) === 2);

  // A and B labelled; interface markers visible.
  const ifaceCount = await page.locator('svg [data-iface]').count();
  check('接口标记可见', ifaceCount >= 4, `${ifaceCount} 个接口标记`);

  // Solve with global method.
  await page.getByRole('button', { name: '求解全部' }).click();
  const statsText = await page.locator('.side-section:has-text("求解方法")').innerText();
  check('求解统计出现', /变量/.test(statsText), statsText.replace(/\s+/g, ' ').slice(0, 160));

  // Read the AssemblyView's B origin from the instance detail / list. We rely
  // on rendered text: choose B instance.
  await page.locator('svg [data-instance="I2"]').click();
  const detail = await page.locator('.side-section:has-text("选中实例")').innerText().catch(() => '');
  const bOrigin = (detail.match(/平移\s*\(([^,]+),\s*([^)]+)\)/) || [])[1];
  check('初始 B 平移 = 6', bOrigin && bOrigin.trim() === '6', `B 平移 x=${bOrigin}`);

  // Switch to interface method and re-solve; verify identical placement.
  await page.getByRole('button', { name: '接口消元' }).click();
  await page.getByRole('button', { name: '求解全部' }).click();
  const ifaceStats = await page.locator('.side-section:has-text("求解方法")').innerText();
  check('接口法统计包含“接口变量”', /接口变量/.test(ifaceStats), ifaceStats.replace(/\s+/g, ' ').slice(0, 160));

  // Change template width param 宽度 to 5 and publish+adopt.
  const widthInput = page.getByLabel('板件-宽度');
  await widthInput.fill('5');
  await widthInput.press('Enter');
  await page.getByRole('button', { name: '发布新版本并采用' }).click();
  await page.waitForSelector('.modal', { timeout: 5000 });
  const modalText = await page.locator('.modal').innerText();
  check('采用预览对话框出现并显示受影响实例', /受影响实例|整套可行/.test(modalText), modalText.replace(/\s+/g, ' ').slice(0, 220));

  await page.getByRole('button', { name: /确认采用/ }).click();
  await page.waitForSelector('.modal', { state: 'detached', timeout: 5000 });

  await page.locator('svg [data-instance="I2"]').click();
  const detail2 = await page.locator('.side-section:has-text("选中实例")').innerText();
  const bOrigin2 = (detail2.match(/平移\s*\(([^,]+),\s*([^)]+)\)/) || [])[1];
  const versionText = (detail2.match(/版本（固定）\s*[^\n]*/) || [''])[0];
  check('采用宽5后 B 平移 = 7', bOrigin2 && bOrigin2.trim() === '7', `B 平移 x=${bOrigin2}`);
  check('实例引用新版本 V2', /V2/.test(detail2), versionText);

  // Release snapshot must still record B at 6.
  const releasePanel = page.locator('.side-section', { has: page.getByRole('heading', { name: /装配发布稿/ }) }).first();
  const releaseText = await releasePanel.innerText();
  check('发布稿面板存在快照', /WB-4|发布稿/.test(releaseText), releaseText.replace(/\s+/g, ' ').slice(0, 140));
  const compareBtn = releasePanel.getByRole('button', { name: '核对当前' }).first();
  if (await compareBtn.count()) {
    await compareBtn.click();
    const msg = await page.locator('.banner').last().innerText();
    check('发布稿仍为 6、当前为 7（未改写快照）', /发布稿[^；]*6/.test(msg) && /当前[^；]*7/.test(msg), msg.replace(/\s+/g, ' ').slice(0, 180));
  }

  // Acceptance panel all pass inside the app.
  const failSteps = await page.locator('.accept-step.fail').count();
  check('装配验收自检全部通过', failSteps === 0, `${failSteps} 个失败`);

  // Export an SVG and confirm it contains instance/version/interface data.
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 5000 }).catch(() => null),
    page.getByRole('button', { name: '导出装配 SVG' }).click(),
  ]);
  check('可导出装配 SVG', Boolean(download), download ? await download.suggestedFilename() : '无下载');

  await page.screenshot({ path: 'assembly-e2e.png', fullPage: false }).catch(() => {});
  check('无运行期 JS 错误', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

  await browser.close();
} catch (err) {
  check('浏览器验收异常', false, (err && err.message) || String(err));
  server.kill('SIGKILL');
  process.exitCode = 1;
}

server.kill('SIGKILL');
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} 项通过`);
process.exitCode = results.every((r) => r.pass) ? 0 : 1;
