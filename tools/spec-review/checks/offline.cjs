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
    async function selectMarkdown(side, name, text) {
      await page.locator('#' + side + 'File').setInputFiles({
        name,
        mimeType: 'text/markdown',
        buffer: Buffer.from(text),
      });
      await page.locator('#status').filter({ hasText: '已读入 ' + name }).waitFor();
    }
    const compare = page.getByRole('button', { name: '开始对照' });
    const { readTable } = require('../../acceptance-audit/audit.js');
    await selectMarkdown('before', 'baseline.md', '## [R1] 原样送审\n先保存。');
    await selectMarkdown('after', 'first-candidate.md', '## [R1] 原样送审\n先查预览。');
    await compare.click();
    await page.locator('#setup > summary').click();
    await page.evaluate(() => {
      const original = File.prototype.text;
      File.prototype.text = async function () {
        if (this.name === 'second-candidate.md')
          await new Promise((resolve) => { window.finishCandidate = resolve; });
        return original.call(this);
      };
    });
    await page.locator('#afterFile').setInputFiles({
      name: 'second-candidate.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('<!--\n## [R2] 退役的草稿\n-->\n## [R2] 新候选\n保存后查预览。'),
    });
    await page.waitForFunction(() => Boolean(window.finishCandidate));
    await page.locator('#requirements').click();
    assert.match(await page.locator('#status').innerText(), /正在读取 Markdown/);
    await compare.click();
    assert.match(await page.locator('#status').innerText(), /正在读取 Markdown/);
    await page.evaluate(() => window.finishCandidate());
    await page.locator('#status').filter({ hasText: '已读入 second-candidate.md' }).waitFor();
    await page.locator('#requirements').click();
    assert.match(await page.locator('#status').innerText(), /版本输入已变更/);
    assert.equal(JSON.parse(await download(page, '#backup')).afterLabel, 'first-candidate.md');
    await compare.click();
    const replacement = JSON.parse(await download(page, '#backup'));
    assert.equal(replacement.afterLabel, 'second-candidate.md');
    assert.match(replacement.after, /保存后查预览/);
    const next = readTable('requirements', await download(page, '#requirements'));
    assert.deepEqual(
      next.map((r) => [r.requirement_id, r.review_disposition, r.review_change]),
      [['R2', '待核对', '新增']]
    );
    assert.match(await page.locator('#status').innerText(), /1 项编号条款移除待处理/);
    await page.locator('#list button').filter({ hasText: '移除 · 原样送审' }).click();
    await page.locator('#state').selectOption('接受变更');
    await page.locator('#owner').fill('评审人');
    await page.locator('#note').fill('确认该条款退出本版');
    await page.getByRole('button', { name: '保存本条处置' }).click();
    assert.doesNotMatch(await download(page, '#requirements'), /R1/);
    assert.doesNotMatch(await page.locator('#status').innerText(), /移除待处理/);

    await page.locator('#setup > summary').click();
    await page.locator('#afterLabel').fill('签发候选版');
    await selectMarkdown('after', 'third-candidate.md', '## [R1] 原样送审\n预览后交审。');
    await page.getByRole('button', { name: '沿原基线续审' }).click();
    const handoff = JSON.parse(await download(page, '#backup'));
    assert.equal(handoff.afterLabel, '签发候选版');
    assert.equal(handoff.priorDecisions[0].fromLabel, 'second-candidate.md');
    assert.deepEqual(handoff.decisions, []);
    assert.match(await page.locator('#priorDecision').innerText(), /前轮参考.*确认该条款退出本版/);
    assert.match(await download(page, '#requirements'), /待核对/);
    await page.reload();
    await page.locator('#bundleFile').setInputFiles({
      name: 'continued.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(handoff)),
    });
    await page.locator('#priorDecision').waitFor();
    assert.match(await download(page, '#report'), /前轮参考.*确认该条款退出本版/);
    await page.locator('#setup > summary').click();
    await page.locator('#demo').click();
    assert.equal(await page.locator('#list button').count(), 3);
    await page.locator('#state').selectOption('需修改');
    await page.getByRole('button', { name: '保存本条处置' }).click();
    assert.match(await page.locator('#status').innerText(), /需要填写负责人/);
    await page.locator('#owner').fill('评审人');
    await page.locator('#note').fill('重新核对旧稿保存');
    await page.getByRole('button', { name: '保存本条处置' }).click();
    await page.locator('#guardPanel > summary').click();
    await page.locator('#guardFile').setInputFiles(path.join(root, 'examples', 'checks.json'));
    await page.locator('#guardRows article').first().waitFor();
    await page.locator('#guardRows article').first().locator('summary').last().click();
    assert.match(await page.locator('#guardRows article').first().innerText(), /L5/);
    const saved = JSON.parse(await download(page, '#backup'));
    assert.equal(saved.decisions.length, 1);
    await page.getByLabel('CSV 交付版本（选填）').fill('release-2');
    const requirements = readTable('requirements', await download(page, '#requirements'));
    assert.ok(requirements.length > 0 && requirements.every((r) => r.version === 'release-2'));
    const afterExport = JSON.parse(await download(page, '#backup'));
    assert.equal(afterExport.afterLabel, saved.afterLabel);
    assert.match(await download(page, '#report'), /重新核对旧稿保存/);
    await page.reload();
    await page.locator('#bundleFile').setInputFiles({
      name: 'review.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({
        ...saved,
        before: saved.before.replaceAll('\n', '\r\n'),
        after: saved.after.replaceAll('\n', '\r\n'),
      })),
    });
    await page.waitForFunction(() => document.querySelectorAll('#guardRows article').length === 2);
    assert.match(await page.locator('#count').innerText(), /已填写处置 1/);
    assert.equal(await page.locator('#deliveryVersion').inputValue(), '');
    assert.match(await download(page, '#requirements'), /需修改/);
    await page.evaluate(() => {
      const original = File.prototype.text;
      window.pendingImports = new Map();
      window.finishedImports = [];
      File.prototype.text = async function () {
        if (!this.name.startsWith('delayed-')) return original.call(this);
        await new Promise((resolve) => window.pendingImports.set(this.name, resolve));
        const text = await original.call(this);
        window.finishedImports.push(this.name);
        return text;
      };
    });
    async function upload(selector, name, data) {
      await page.locator(selector).setInputFiles({
        name,
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(data)),
      });
    }
    await upload('#guardFile', 'delayed-checks.json', { schema: 1, checks: saved.checks });
    await upload('#bundleFile', 'delayed-review.json', saved);
    await page.waitForFunction(() => window.pendingImports.size === 2);
    await upload('#bundleFile', 'next-review.json', {
      ...saved,
      afterLabel: '下一轮候选',
      decisions: [],
      checks: [],
    });
    await page.locator('#status').filter({ hasText: '下一轮候选' }).waitFor();
    await page.evaluate(() => {
      for (const release of window.pendingImports.values()) release();
    });
    await page.waitForFunction(() => window.finishedImports.length === 2);
    assert.match(await page.locator('#status').innerText(), /下一轮候选/);
    assert.equal(await page.locator('#guardRows article').count(), 0);
    assert.equal(JSON.parse(await download(page, '#backup')).afterLabel, '下一轮候选');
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
