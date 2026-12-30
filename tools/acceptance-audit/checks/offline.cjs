'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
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
    assert.match(second.sources.runs, /sample-acceptance\.xlsx \/ .+/);
    await page.locator('#inputMode').selectOption('csv');
    const csv = {
      requirements: 'requirement_id,title,version,review_change,review_disposition\n' +
        'R-02,管理员可导出逾期借阅,v1.1,修改,\n' +
        'R-03,核对跨馆续借条件,v1.2,,待核对',
      cases: 'case_id,requirement_id,scenario,case_revision\n' +
        'C-01,R-01,填写归还期限后提交,\nC-02,R-01,留空归还期限再提交,\n' +
        'C-03,R-02,筛选逾期后导出,export-path\nC-04,R-99,从历史记录打开借阅详情,new-path',
      runs: 'case_id,version,result,evidence,case_revision,run_id\n' +
        'C-03,v1.1,passed,上轮导出记录,export-path,\n' +
        'C-03,v1.2,passed,report.json · T1-C1,export-path,export-review-batch\n' +
        'C-04,v1.2,passed,report.json · T1-C1,old-path,detail-review-batch',
    };
    for (const [key, value] of Object.entries(csv)) {
      await page.locator('#' + key).setInputFiles({
        name: key + '.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(value),
      });
    }
    await page.locator('#previousSnapshot').setInputFiles({
      name: 'previous.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(second)),
    });
    await page.locator('#version').fill('v1.2');
    await page.locator('#baseline').fill('v1.1');
    await page.getByRole('button', { name: '检查文件' }).click();
    const scope = page.locator('#scopePanel');
    await page.locator('#scopeNote').filter({ hasText: 'v1.1 → v1.2' }).waitFor({ state: 'attached' });
    assert.match(await page.locator('#scopeNote').textContent(), /上轮源表.*sample-acceptance\.xlsx.*本轮源表.*runs\.csv/);
    if ((await scope.getAttribute('open')) === null) await scope.locator('summary').click();
    const changed = page.locator('#scopeRows tr').filter({ hasText: '用例 C-03' });
    assert.match(await changed.innerText(), /本轮通过依据待核对/);
    const pending = page.locator('#scopeRows tr').filter({ hasText: '用例 C-02' });
    assert.match(await pending.innerText(), /本轮待续验[\s\S]*未执行/);
    const comparison = page.locator('#comparePanel');
    if ((await comparison.getAttribute('open')) === null)
      await comparison.locator('summary').click();
    const compared = await page.locator('#compareRows tr').filter({ hasText: 'C-03' }).innerText();
    assert.match(compared, /本版通过依据待核对/);
    assert.match(compared, /执行路径 export-path[\s\S]*当前用例路径 export-path/);
    const handoff = await download(page, '#save');
    assert.match(handoff, /C-03.*本轮通过依据待核对/);
    assert.match(handoff, /R-02.*本轮评审记录修改/);
    assert.match(handoff, /C-02.*本轮待续验/);
    assert.match(handoff, /上轮源表.*sample-acceptance\.xlsx/);
    assert.match(handoff, /本轮源表.*runs\.csv/);
    const trace = page.locator('#traceSearch');
    const tracePanel = trace.locator('xpath=ancestor::details');
    if ((await tracePanel.getAttribute('open')) === null) await tracePanel.locator('summary').click();
    await trace.fill('export-review-batch');
    assert.equal(await page.locator('#traceRows tr').count(), 1);
    assert.match(await page.locator('#traceRows').innerText(), /C-03[\s\S]*未核对证据包/);

    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'acceptance-batch-'));
    const manifest = path.join(folder, 'report.json');
    await fs.writeFile(manifest, JSON.stringify({
      schema: 1, run_id: 'export-review-batch', results: [{
        id: 'T1-C1', case_id: 'C-03', requirement_id: 'R-02', version: 'v1.2',
        result: 'passed', evidence: 'report.json · T1-C1', case_revision: 'export-path', steps: [],
      }],
    }));
    try {
      const evidence = page.locator('#evidenceDir');
      await evidence.locator('xpath=ancestor::details').locator('summary').click();
      await evidence.setInputFiles(folder);
      await page.getByRole('button', { name: '检查文件' }).click();
      const filter = page.locator('#compareFilter');
      const detail = page.locator('#compareRows tr').filter({ hasText: 'C-04' });
      await detail.waitFor();
      for (const observation of ['本版另批证据待核对', '路径版本不同或缺失']) {
        await filter.selectOption(observation);
        assert.equal(await page.locator('#compareRows tr').count(), 1);
        assert.match(await detail.innerText(), /本版另批证据待核对 · 路径版本不同或缺失/);
      }
      await page.locator('#clearEvidence').click();
      await page.locator('#requirements').setInputFiles({
        name: 'requirements.csv', mimeType: 'text/csv',
        buffer: Buffer.from(csv.requirements.replace('v1.1', 'v1.2')),
      });
      await page.getByRole('button', { name: '检查文件' }).click();
      await page.locator('#metrics small').filter({ hasText: '其中 1 条仅核对执行表' }).waitFor();
      assert.match(await changed.textContent(), /本轮待核对证据包.*仅按执行表计入通过/);
      const unchecked = await download(page, '#saveSnapshot');
      await page.locator('#previousSnapshot').setInputFiles({
        name: 'unchecked.json', mimeType: 'application/json', buffer: Buffer.from(unchecked),
      });
      await page.getByRole('button', { name: '检查文件' }).click();
      await page.locator('#scopeNote').filter({ hasText: 'v1.2 → v1.2' }).waitFor();
      assert.match(await changed.textContent(), /本轮待核对证据包/);
      const pendingRequirement = page.locator('#scopeRows tr').filter({ hasText: '需求 R-03' });
      assert.match(await pendingRequirement.innerText(), /本轮评审待处理/);
      const handoff = await download(page, '#save');
      assert.match(handoff, /C-03.*本轮待核对证据包/);
      assert.match(handoff, /\| R-03 \| 本轮评审待处理 .*核对跨馆续借条件/);
      await page.locator('#runs').setInputFiles({
        name: 'runs.csv', mimeType: 'text/csv', buffer: Buffer.from(csv.runs +
          '\nC-04,v1.2,failed,接收环境详情失败,new-path,receipt-feedback'),
      });
      await page.getByRole('button', { name: '检查文件' }).click();
      await trace.fill('receipt-feedback');
      const feedback = /批次 detail-review-batch · 执行路径 old-path.*失败 · 批次 receipt-feedback · 执行路径 new-path · 接收环境详情失败/;
      const feedbackTrace = page.locator('#traceRows tr').filter({ hasText: 'receipt-feedback' });
      await feedbackTrace.waitFor();
      assert.match(await feedbackTrace.textContent(), feedback);
      await filter.selectOption('结论重复，待核对');
      assert.match(await detail.textContent(), feedback);
      const feedbackScope = page.locator('#scopeRows tr').filter({ hasText: '用例 C-04' });
      assert.match(await feedbackScope.textContent(), feedback);
      assert.match(await download(page, '#save'), feedback);
      const feedbackSnapshot = JSON.parse(await download(page, '#saveSnapshot'));
      assert.deepEqual(feedbackSnapshot.cases.find((item) => item.id === 'C-04').duplicateRuns.map(
        ({ runId }) => runId), ['detail-review-batch', 'receipt-feedback']);
    } finally {
      await fs.unlink(manifest);
      await fs.rmdir(folder);
    }
    const { suggest } = require('../column-map');
    const fresh = suggest(csv);
    const outdated = structuredClone(fresh);
    outdated.tables.requirements.assign.title = 2;
    delete outdated.tables.requirements.assign.version;
    await page.evaluate(() => {
      const original = File.prototype.text;
      window.pendingColumns = new Map();
      window.finishedColumns = [];
      File.prototype.text = async function () {
        if (!this.name.startsWith('delayed-')) return original.call(this);
        await new Promise((resolve) => window.pendingColumns.set(this.name, resolve));
        const text = await original.call(this);
        window.finishedColumns.push(this.name);
        return text;
      };
    });
    async function selectColumns(name, profile) {
      await page.locator('#columnFile').setInputFiles({
        name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(profile)),
      });
    }
    await selectColumns('delayed-before-demo.json', outdated);
    await page.waitForFunction(() => window.pendingColumns.has('delayed-before-demo.json'));
    await page.getByRole('button', { name: '检查文件' }).click();
    await page.waitForFunction(() => {
      const status = document.getElementById('status').textContent;
      return status.includes('匹配执行') || status.includes('列配置仍在读取');
    });
    assert.equal(await page.locator('#result').isVisible(), false, '列配置还未读完时生成了可导出的旧口径结果');
    assert.match(await page.locator('#status').textContent(), /列配置仍在读取/);
    await page.locator('#demo').click();
    await page.evaluate(() => window.pendingColumns.get('delayed-before-demo.json')());
    await page.waitForFunction(() => window.finishedColumns.length === 1);
    assert.equal(await page.locator('#result').isVisible(), true);
    await selectColumns('delayed-before-new-choice.json', outdated);
    await page.waitForFunction(() => window.pendingColumns.has('delayed-before-new-choice.json'));
    await selectColumns('new-choice.json', fresh);
    await page.locator('#columnStatus').filter({ hasText: '配置已载入' }).waitFor({ state: 'attached' });
    await page.evaluate(() => window.pendingColumns.get('delayed-before-new-choice.json')());
    await page.waitForFunction(() => window.finishedColumns.length === 2);
    await page.locator('#mappingPanel > summary').click();
    const chosen = JSON.parse(await download(page, '#exportColumns'));
    assert.deepEqual(chosen, fresh);
    await selectColumns('delayed-before-reset.json', outdated);
    await page.waitForFunction(() => window.pendingColumns.has('delayed-before-reset.json'));
    await page.locator('#resetColumns').click();
    await page.getByRole('button', { name: '检查文件' }).click();
    await page.locator('#result').waitFor();
    await page.evaluate(() => window.pendingColumns.get('delayed-before-reset.json')());
    await page.waitForFunction(() => window.finishedColumns.length === 3);
    assert.equal(await page.locator('#result').isVisible(), true);
    assert.match(await page.locator('#columnStatus').textContent(), /已恢复按标准列名检查/);
    assert.match(await download(page, '#save'), /v1\.2/);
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
