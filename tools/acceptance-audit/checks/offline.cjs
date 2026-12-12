'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, firefox } = require('playwright-core');
const root = path.resolve(__dirname, '..');
async function download(page, selector) {
  const ready = page.waitForEvent('download');
  await page.locator(selector).click();
  return fs.readFile(await (await ready).path(), 'utf8');
}
async function run(engine) {
  if (!['chromium', 'firefox'].includes(engine)) throw Error('请选择 chromium 或 firefox');
  const browser = await (engine === 'firefox' ? firefox : chromium).launch();
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 1100, height: 800 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => dialog.accept());
    const entry = process.argv[3] ? path.resolve(process.argv[3]) : path.join(root, 'index.html');
    await page.goto(pathToFileURL(entry).href);
    await page.locator('#demo').click();
    const fixture = page.waitForEvent('download');
    await page.getByRole('link', { name: '下载示例工作簿' }).click();
    assert.deepEqual(
      await fs.readFile(await (await fixture).path()),
      await fs.readFile(path.join(root, 'examples', 'sample-acceptance.xlsx'))
    );
    assert.equal(await page.locator('#rows tr').count(), 5);
    const first = JSON.parse(await download(page, '#saveSnapshot'));
    assert.equal(first.version, 'v1.2');
    await page.locator('#inputMode').selectOption('xlsx');
    await page
      .locator('#xlsxFile')
      .setInputFiles(path.join(root, 'examples', 'sample-acceptance.xlsx'));
    await page.locator('#sheet-runs').waitFor();
    await page.locator('#version').fill('v1.1');
    await page.locator('#previousSnapshot').setInputFiles({
      name: 'previous.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(first)),
    });
    await page.getByRole('button', { name: '检查文件' }).click();
    await page.locator('#scopePanel > summary').click();
    assert.match(await page.locator('#scopeNote').innerText(), /v1.2 → v1.1/);
    assert.match(await page.locator('#scopeRows').innerText(), /执行状态变化/);
    const report = await download(page, '#save');
    assert.match(report, /两轮验收清单对照/);
    assert.match(report, /本版未执行/);
    const second = JSON.parse(await download(page, '#saveSnapshot'));
    assert.equal(second.cases.find((c) => c.id === 'C-03').state, '通过');
    assert.equal(second.cases.find((c) => c.id === 'C-01').state, '未执行');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      '页面不能产生横向溢出'
    );
    assert.deepEqual(errors, []);
    console.log(engine, browser.version(), 'offline workflow passed');
  } finally {
    await browser.close();
  }
}
run(process.argv[2] || 'chromium').catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
