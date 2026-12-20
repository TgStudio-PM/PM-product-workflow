'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { audit, markdown, readCSV } = require('../audit');
const { verify } = require('../evidence');
function fixture() {
  const shot = 'screenshots/T1-C1.png';
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 20]);
  const evidence = 'report.json · T1-C1 · ' + shot;
  const sources = {
    requirements: 'requirement_id,title\nR1,核对回执',
    cases: 'case_id,requirement_id,scenario,case_revision\nC1,R1,打开台账,revision-a',
    runs:
      'case_id,version,result,evidence,case_revision,run_id\nC1,v2,passed,' +
      evidence +
      ',revision-a,演练批次',
  };
  const record = {
    id: 'T1-C1',
    case_id: 'C1',
    requirement_id: 'R1',
    version: 'v2',
    result: 'passed',
    evidence,
    case_revision: 'revision-a',
    screenshot: shot,
    steps: [],
  };
  const manifest = {
    schema: 1,
    run_id: '演练批次',
    results: [record],
    screenshotSha256: { [shot]: createHash('sha256').update(bytes).digest('hex') },
  };
  const files = new Map([[shot, bytes]]);
  const read = async (name) => {
    if (name === 'report.json') return Buffer.from(JSON.stringify(manifest));
    if (!files.has(name)) throw Error('不存在');
    return files.get(name);
  };
  return { report: audit(sources, 'v2', 'v1'), sources, manifest, record, files, read, shot };
}
test('逐条核对批次、版本、业务关联与画面摘要，保留原表', async () => {
  const f = fixture();
  const result = await verify(f.report, f.read);
  assert.deepEqual(result.attachments, { runId: '演练批次', matched: 1, failed: 0, pending: 0, other: 0 });
  assert.equal(result.evidenced, 1);
  assert.equal(f.report.attachments, undefined);
  assert.match(markdown(result), /1 张画面 SHA-256 与报告一致/);
});

test('同版两批证据分开核对，快照保留未提交批次及其原始结论', async () => {
  const f = fixture();
  const history = require('../scope-history');
  f.sources.cases += '\nC2,R1,核对详情,revision-b';
  f.sources.runs += '\nC2,v2,passed,report.json · T1-C1,revision-b,另一执行批次';
  const original = audit(f.sources, 'v2', 'v1');
  const report = await verify(original, f.read);
  assert.equal(original.evidenced, 2);
  assert.equal(report.evidenced, 1);
  assert.equal(report.attachments.failed, 0);
  assert.equal(report.attachments.pending, 1);
  assert.deepEqual(
    report.issues.map((i) => [i.rule, i.line, i.id]),
    [['其他批次待核对', 3, 'C2']]
  );
  assert.equal(report.comparison.entries[1].observation, '本版另批证据待核对');
  const [, second] = history.validate(history.snapshot(f.sources, report)).cases;
  assert.equal(second.state, '通过');
  assert.equal(second.evidenced, false);
  assert.equal(second.attachment, 'pending');
  assert.match(markdown(report), /其他批次待核对 1 条/);
  assert.match(history.side([second], 'cases'), /其他批次待核对/);

  const partial = history.snapshot(f.sources, report);
  const tableOnly = history.snapshot(f.sources, original);
  const reopened = history.compare(partial, tableOnly);
  const detail = reopened.entries.find((entry) => entry.type === 'cases' && entry.id === 'C2');
  assert.ok(detail.changes.includes('本轮待核对证据包'));
  assert.ok(!detail.changes.includes('本轮通过依据符合诊断条件'));
  assert.match(history.markdown(reopened), /C2.*仅按执行表计入通过.*附件 未核对证据包/);
  assert.match(markdown(original), /其中 2 条仅核对执行表，证据包待核对/);

  const stillMissing = history.compare(tableOnly, tableOnly);
  assert.equal(stillMissing.changed, 0);
  assert.equal(stillMissing.carriedForward, 2);
  assert.match(history.markdown(stillMissing), /C2.*本轮待核对证据包/);

  f.files.delete(f.shot);
  const withBrokenShot = await verify(original, f.read);
  assert.equal(withBrokenShot.attachments.failed, 1);
  assert.equal(withBrokenShot.attachments.pending, 1);
  assert.equal(withBrokenShot.evidenced, 0);
});

test('等待另批证据时，导出保留同一用例原来的路径版本冲突', async () => {
  const f = fixture();
  f.sources.cases += '\nC2,R1,核对详情,new-path';
  f.sources.runs += '\nC2,v2,passed,report.json · T1-C1,old-path,另一执行批次';
  const result = await verify(audit(f.sources, 'v2', 'v1'), f.read);
  assert.match(
    markdown(result),
    /C2.*执行路径 old-path.*本版另批证据待核对 · 路径版本不同或缺失.*当前用例路径 new-path/
  );
});

test('接续时未选证据包，快照和报告明确区分表内核对与已经验过的包', async () => {
  const history = require('../scope-history');
  const f = fixture();
  const verified = history.snapshot(f.sources, await verify(f.report, f.read));
  const tableOnly = history.validate(history.snapshot(f.sources, f.report));
  assert.equal(tableOnly.cases[0].evidenced, true);
  assert.equal(tableOnly.cases[0].attachment, 'unchecked');
  assert.match(markdown(f.report), /C1.*仅核对执行表，未核对证据包/);
  const comparison = history.compare(verified, tableOnly);
  assert.match(history.markdown(comparison), /C1.*已核对画面 SHA-256.*未核对证据包/);
});

test('快照保留附件检查导致的通过依据变化', async () => {
  const history = require('../scope-history');
  const f = fixture();
  f.sources.runs = { name: '接收版.xlsx / 执行记录', rows: readCSV(f.sources.runs) };
  const report = audit(f.sources, 'v2');
  const baseline = history.snapshot(f.sources, await verify(report, f.read));
  f.files.delete(f.shot);
  const invalid = await verify(report, f.read);
  assert.equal(invalid.issues[0].file, '接收版.xlsx / 执行记录');
  const current = history.snapshot(f.sources, invalid);
  assert.equal(baseline.cases[0].evidenced, true);
  assert.equal(current.cases[0].evidenced, false);
  const row = history.compare(baseline, current).entries.find((e) => e.type === 'cases');
  assert.ok(row.changes.includes('本轮通过依据待核对'));
});

test('同版可按批次同时匹配，批次内同名画面独立读取', async () => {
  const first = fixture();
  const second = fixture();
  second.manifest.run_id = '复核批次';
  second.record.case_id = 'C2';
  const secondBytes = Buffer.concat([second.files.get(second.shot), Buffer.from('复核')]);
  second.files.set(second.shot, secondBytes);
  second.manifest.screenshotSha256[second.shot] = createHash('sha256').update(secondBytes).digest('hex');
  first.sources.cases += '\nC2,R1,复核详情,revision-a';
  first.sources.runs += '\nC2,v2,passed,' + second.record.evidence + ',revision-a,复核批次';
  const original = audit(first.sources, 'v2');
  const result = await verify(original, [first.read, second.read]);
  assert.deepEqual(result.attachments, {
    runIds: ['演练批次', '复核批次'], matched: 2, failed: 0, pending: 0, other: 0,
  });
  assert.equal(result.evidenced, 2);
  assert.deepEqual(result.issues, []);
  assert.doesNotMatch(markdown(result), /仅核对执行表，证据包待核对/);

  second.files.delete(second.shot);
  const incomplete = await verify(original, [first.read, second.read]);
  assert.equal(incomplete.evidenced, 1);
  assert.deepEqual(incomplete.issues.map((issue) => issue.id), ['C2']);
  await assert.rejects(verify(original, [first.read, first.read]), /同一个批次号/);
});
test('删图、错批、错误结论、同号重复、替换截图和无效路径均在对应表行指出', async () => {
  const mutate = [
    (f) => f.files.clear(),
    (f) => {
      f.manifest.run_id = '其他批次';
    },
    (f) => {
      f.record.result = 'failed';
    },
    (f) => {
      f.manifest.results.push({ ...f.record });
    },
    (f) => f.files.set(f.shot, Buffer.concat([f.files.get(f.shot), Buffer.from('改')])),
    (f) => {
      f.record.steps.push({ number: 1, screenshot: '../outside.png' });
    },
    (f) => {
      delete f.manifest.screenshotSha256[f.shot];
    },
  ];
  for (const change of mutate) {
    const f = fixture();
    change(f);
    const result = await verify(f.report, f.read);
    assert.equal(result.evidenced, 0);
    assert.equal(result.attachments.failed, 1);
    assert.deepEqual(
      result.issues.map((i) => [i.rule, i.file, i.line, i.id]),
      [['证据包不匹配', 'runs.csv', 2, 'C1']]
    );
    assert.equal(result.comparison.entries[0].observation, '本版证据包待复核');
  }
});
test('旧证据包、其他形式依据和未附截图的记录保留不同核验口径', async () => {
  const f = fixture();
  delete f.manifest.screenshotSha256;
  assert.match((await verify(f.report, f.read)).trace[0].attachment.detail, /未提供摘要/);
  f.report.trace[0].evidence = '走查会议纪要 12';
  assert.equal((await verify(f.report, f.read)).attachments.other, 1);
  const g = fixture();
  g.record.screenshot = null;
  g.record.evidence = 'report.json · T1-C1';
  g.report.trace[0].evidence = g.record.evidence;
  assert.match((await verify(g.report, g.read)).trace[0].attachment.detail, /未附截图/);
  g.record.evidence += ' · 目标版本核对';
  g.report.trace[0].evidence = g.record.evidence;
  assert.equal((await verify(g.report, g.read)).attachments.matched, 1);
  await assert.rejects(
    verify(g.report, async () => new Uint8Array()),
    /目录根部/
  );
});

test('空执行依据沿用执行表诊断，不计入其他形式依据', async () => {
  const f = fixture();
  f.sources.cases += '\nC2,R1,后续复核,\nC3,R1,核对失败,\nC4,R1,人工验收,';
  f.sources.runs += '\nC2,v2,pending,,,\nC3,v2,failed,,,\nC4,v2,passed,人工验收纪要,,';
  const result = await verify(audit(f.sources, 'v2'), f.read);
  assert.equal(result.attachments.matched, 1);
  assert.equal(result.attachments.other, 1);
  const [, waiting, failed, manual] = result.trace;
  assert.equal(waiting.state, '待执行');
  assert.equal(waiting.attachment, undefined);
  assert.equal(failed.state, '失败');
  assert.equal(failed.attachment, undefined);
  assert.equal(manual.attachment.state, 'other');
  assert.ok(result.issues.some((issue) => issue.id === 'C3' && issue.rule === '缺执行依据'));
  assert.match(markdown(result), /其他形式依据 1 条/);
});

test('执行依据中的最终截图必须与报告画面字段一致', async () => {
  const f = fixture();
  f.record.screenshot = null;
  f.files.delete(f.shot);
  const result = await verify(f.report, f.read);
  assert.equal(result.evidenced, 0);
  assert.equal(result.attachments.failed, 1);
  assert.equal(result.trace[0].state, '通过');
  assert.match(result.trace[0].attachment.detail, /最终画面与报告的画面字段不一致/);
});

test('摘要与 PNG 标识的核验差异进入快照，旧快照保留未知', async () => {
  const history = require('../scope-history');
  const f = fixture();
  const original = history.snapshot(f.sources, await verify(f.report, f.read));
  delete f.manifest.screenshotSha256;
  const legacyReport = history.snapshot(f.sources, await verify(f.report, f.read));
  const comparison = history.compare(original, legacyReport);
  const row = comparison.entries.find((e) => e.type === 'cases');
  assert.deepEqual(row.changes, ['画面核验范围变化']);
  assert.match(history.markdown(comparison), /已核对画面 SHA-256.*仅核对 PNG 文件标识/);
  const legacySnapshot = structuredClone(original);
  delete legacySnapshot.cases[0].screenshotCheck;
  assert.equal(history.compare(legacySnapshot, legacyReport).changed, 0);
  assert.match(history.side(legacySnapshot.cases, 'cases'), /快照未记录画面核验范围/);
});
