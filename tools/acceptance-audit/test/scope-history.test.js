'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const Audit = require('../audit'),
  History = require('../scope-history');
function tables(version = 'A') {
  return {
    requirements:
      'requirement_id,title,source_status,version\n01,归还,已确认,' +
      version +
      '\n02,续借,已确认,' +
      version,
    cases:
      'case_id,requirement_id,scenario,case_revision\nC1,01,打开详情,step-1\nC2,02,保存草稿,step-2',
    runs:
      'case_id,version,result,evidence,case_revision,run_id\nC1,' +
      version +
      ',passed,演练记录,step-1,batch-1\nC2,' +
      version +
      ',failed,候选实测,step-2,batch-1',
  };
}
function snap(data, version) {
  return History.validate(History.snapshot(data, Audit.audit(data, version)));
}
test('两轮各用当时的清单；范围移除、用例改属、路径修订与未执行分别呈现', () => {
  const a = snap(tables(), 'A'),
    data = tables('B');
  data.requirements =
    'requirement_id,title,source_status,version\n02,续借,待确认,B\n03,跨馆,已确认,B';
  data.cases =
    'case_id,requirement_id,scenario,case_revision\nC2,03,保留旧号,step-3\nC3,02,签收,step-4';
  data.runs =
    'case_id,version,result,evidence,case_revision,run_id\nC3,B,passed,回执,step-4,batch-2';
  const b = snap(data, 'B'),
    result = History.compare(a, b);
  const row = (kind, id) => result.entries.find((e) => e.type === kind && e.id === id);
  assert.deepEqual(row('requirements', '01').changes, ['本轮不在清单']);
  assert.deepEqual(row('cases', 'C1').changes, ['本轮不在清单']);
  assert.ok(row('cases', 'C2').changes.includes('路径版本变化'));
  assert.ok(row('cases', 'C2').changes.includes('所属需求变化'));
  assert.equal(row('cases', 'C2').after[0].state, '未执行');
  assert.deepEqual(row('requirements', '03').changes, ['本轮新增']);
  assert.match(History.markdown(result), /本轮不在清单/);
});
test('重排表格不产生差异，重复编号不匹配，不使用行号替代身份', () => {
  const data = tables(),
    a = snap(data, 'A');
  for (const k of Object.keys(data)) {
    const [h, ...rows] = data[k].split('\n');
    data[k] = [h, ...rows.reverse()].join('\n');
  }
  assert.equal(History.compare(a, snap(data, 'A')).changed, 0);
  data.cases += '\nC1,02,重复,other';
  const duplicate = History.compare(a, snap(data, 'A')).entries.find(
    (e) => e.type === 'cases' && e.id === 'C1'
  );
  assert.deepEqual(duplicate.changes, ['编号待核对']);
  assert.equal(duplicate.after.length, 2);
});

test('交接报告保留两轮各自的源表，旧快照的来源明确未知', () => {
  const withWorkbook = (version, name) => Object.fromEntries(
    Object.entries(tables(version)).map(([key, csv]) => [
      key, { name: name + ' / ' + key, rows: Audit.readCSV(csv) },
    ])
  );
  const before = snap(withWorkbook('A', '上轮.xlsx'), 'A');
  const after = snap(withWorkbook('B', '本轮.xlsx'), 'B');
  const comparison = History.compare(before, after);
  assert.equal(comparison.changed, 0);
  assert.equal(comparison.beforeSources.runs, '上轮.xlsx / runs');
  assert.equal(comparison.afterSources.runs, '本轮.xlsx / runs');
  assert.match(History.markdown(comparison), /上轮源表.*上轮\.xlsx \/ runs/);
  assert.match(History.markdown(comparison), /本轮源表.*本轮\.xlsx \/ runs/);
  delete before.sources;
  assert.match(History.markdown(History.compare(before, after)), /上轮源表　快照未记录源表/);
  assert.throws(() => History.validate({ ...after, sources: { runs: '本轮.xlsx / runs' } }),
    /快照源表格式/);
});
test('状态未变的未完成用例继续出现在交接清单，已验通过的用例无需重复', () => {
  const makeRound = (version) => {
    const data = tables(version);
    data.cases += '\nC3,02,检查缺失依据,\nC4,02,继续处理阻塞,\nC5,02,未执行路径,';
    data.runs += `\nC3,${version},passed,,,\nC4,${version},blocked,等待接入,,`;
    return snap(data, version);
  };
  const result = History.compare(makeRound('A'), makeRound('B'));
  assert.equal(result.changed, 0);
  assert.equal(result.carriedForward, 4);
  const handoff = History.markdown(result);
  assert.match(handoff, /C2.*本轮待续验.*候选实测/);
  assert.match(handoff, /C3.*本轮通过依据待核对/);
  assert.match(handoff, /C4.*本轮待续验.*等待接入/);
  assert.match(handoff, /C5.*本轮待续验.*未执行/);
  assert.doesNotMatch(handoff, /\| C1 \|/);
});
test('两方反馈均可随快照接力，重排执行记录不算反馈改变', () => {
  const a = tables('A'), b = tables('B');
  a.runs += '\nC2,A,passed,前端详情通过,step-3,frontend';
  b.runs += '\nC2,B,passed,前端详情通过,step-3,frontend';
  const [header, ...rows] = b.runs.split('\n');
  b.runs = [header, ...rows.reverse()].join('\n');
  const before = snap(a, 'A');
  const compare = (old, current) => History.compare(old, snap(current, 'B'));
  const details = (report) => report.entries.find((e) => e.type === 'cases' && e.id === 'C2');
  const same = compare(before, b);
  assert.equal(same.changed, 0);
  assert.equal(details(same).carryForward, '本轮待续验');
  assert.match(History.markdown(same), /C2.*批次 frontend.*执行路径 step-3 · 前端详情通过/);
  b.runs = b.runs.replace('候选实测', '接收环境详情仍失败');
  const changed = compare(before, b);
  assert.deepEqual(details(changed).changes, ['重复执行明细变化']);
  assert.match(History.markdown(changed), /C2.*批次 frontend.*接收环境详情仍失败/);
  const legacy = structuredClone(before);
  delete legacy.cases[1].duplicateRuns;
  assert.equal(details(compare(legacy, b)).carryForward, '本轮待续验');
  assert.match(History.side(legacy.cases.slice(1), 'cases'), /快照未记录重复执行明细/);
  before.cases[1].duplicateRuns[0].line = 99;
  assert.throws(() => History.validate(before), /重复执行明细无效/);
});
test('错误的文件类型、负行号及伪造结构拒绝，原始数据不变', () => {
  const a = snap(tables(), 'A'),
    orig = JSON.stringify(a);
  for (const edit of [
    (b) => {
      b.kind = 'report';
    },
    (b) => {
      b.cases[0].line = -1;
    },
    (b) => {
      b.cases[0].runLines = ['x'];
    },
  ]) {
    const b = structuredClone(a);
    edit(b);
    assert.throws(() => History.compare(a, b));
  }
  assert.equal(JSON.stringify(a), orig);
});

test('执行结论仍通过但需求版本过期时，用例出现在两轮差异', () => {
  const a = snap(tables(), 'A');
  const data = tables('B');
  data.requirements = tables().requirements;
  const current = snap(data, 'B');
  const legacy = structuredClone(a);
  delete legacy.cases[0].evidenced;
  for (const previous of [a, legacy]) {
    const report = History.compare(previous, current);
    const row = report.entries.find((entry) => entry.type === 'cases' && entry.id === 'C1');
    assert.deepEqual(row.changes, ['本轮通过依据待核对']);
    assert.equal(row.after[0].state, '通过');
    assert.equal(row.after[0].evidenced, false);
    assert.match(History.markdown(report), /C1.*本轮通过依据待核对/);
  }
  assert.match(History.side(legacy.cases.slice(0, 1), 'cases'), /快照未记录依据状态/);
});
test('未处理的需求在同版补验清单持续出现，即使尚未建立用例', () => {
  const data = tables();
  data.requirements =
    'requirement_id,title,source_status,version,review_disposition\n' +
    '01,归还,已确认,A,接受变更\n02,续借,已确认,A,已处理\n' +
    '03,替代校验方案,已确认,A,待核对\n' +
    '04,补充说明,待确认,A,\n' +
    '05,查收范围,已确认,older,';
  const first = snap(data, 'A');
  const next = snap(data, 'A');
  const result = History.compare(first, next);
  const carriedRequirements = (view) => view.entries
    .filter((entry) => entry.type === 'requirements' && entry.carryForward)
    .map(({ id, carryForward }) => [id, carryForward]);
  assert.equal(result.changed, 0);
  assert.deepEqual(carriedRequirements(result), [
    ['03', '本轮评审待处理'],
    ['04', '需求状态待核对'],
    ['05', '需求版本不匹配'],
  ]);
  const handoff = History.markdown(result);
  assert.match(handoff, /\| 03 \| 本轮评审待处理 .*替代校验方案/);
  assert.doesNotMatch(handoff, /\| 01 \|/);
  data.requirements = data.requirements.replace('A,待核对', 'A,已处理');
  const resolved = History.compare(next, snap(data, 'A'));
  assert.deepEqual(carriedRequirements(resolved).map(([id]) => id), ['04', '05']);
});
