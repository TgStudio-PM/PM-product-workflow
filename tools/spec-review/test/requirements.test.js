'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { continueReview, markdown, requirementsCSV, validate } = require('../review');
const before = '# 规则\n## [R1] 未变化';
const after = before + '\n## [R2] 含有,逗号与"引号"\n\n# 附录';
const bundle = { schema: 1, before, after, beforeLabel: 'v1', afterLabel: 'v2', decisions: [] };
test('整个本版的稳定编号被导出，保持 BOM、转义和原文行号', () => {
  const r = requirementsCSV(bundle);
  assert.equal(r.count, 2);
  assert.equal(r.text.charCodeAt(0), 0xfeff);
  assert.match(r.text, /review_disposition/);
  assert.ok(r.text.includes('"R1","未变化","2","v2","",""'));
  assert.ok(r.text.includes('"R2","含有,逗号与""引号""","3","v2","","待核对","新增"'));
  assert.doesNotMatch(requirementsCSV({ ...bundle, after: before }).text, /review_disposition/);
});

test('移除处置保留在评审，不混入本版需求 CSV', () => {
  const removal = {
    ...bundle,
    before: before + '\n## [OLD] 打印印样\n打开打印窗口。',
    after: before,
  };
  const csv = requirementsCSV(removal);
  assert.equal(csv.count, 1);
  assert.doesNotMatch(csv.text, /OLD|review_disposition/);
  assert.match(csv.notice, /1 项编号条款移除待处理/);
  assert.match(markdown(removal), /打印印样/);
  const withDecision = (state) => ({ ...removal, decisions: [{
    key: 'id:OLD', state, owner: '评审人', note: '先核对替代操作',
  }] });
  assert.match(requirementsCSV(withDecision('需修改')).notice, /移除待处理/);
  assert.equal(requirementsCSV(withDecision('接受变更')).notice, '');
  assert.equal(requirementsCSV(withDecision('已处理')).text, csv.text);
});

test('同一基线续审只带入历史参考，已接受的旧结论不计入新候选', () => {
  const baseline = '## [FILTER] 筛选\n按区域\n\n## [PRINT] 打印\n打开打印窗口\n\n## [SIZE] 尺寸\n固定宽度';
  const candidate = baseline.replace('按区域', '按两个区域').replace('## [PRINT] 打印\n打开打印窗口\n\n', '');
  const previous = {
    ...bundle, before: baseline, after: candidate, afterLabel: '候选 B',
    checks: [{ id: 'filter', clauseId: 'FILTER', expect: 'present', phrase: '两个区域', basis: '已核对范围' }],
    decisions: [
      { key: 'id:FILTER', state: '接受变更', owner: '评审甲', note: '已接受两个区域' },
      { key: 'id:PRINT', state: '需修改', owner: '评审乙', note: '先核对替代操作' },
    ],
  };
  const next = {
    ...bundle, before: baseline.replaceAll('\n', '\r\n'),
    after: candidate.replace('固定宽度', '可选宽度'), afterLabel: '候选 C',
  };
  const continued = continueReview(previous, next);
  assert.deepEqual(continued.decisions, []);
  assert.deepEqual(continued.checks, previous.checks);
  assert.notEqual(continued.checks, previous.checks);
  assert.deepEqual(continued.priorDecisions.map(({ key, fromLabel }) => [key, fromLabel]), [
    ['id:FILTER', '候选 B'], ['id:PRINT', '候选 B'],
  ]);
  const csv = requirementsCSV(continued);
  assert.match(csv.text, /"FILTER".*"待核对","修改"/);
  assert.match(csv.notice, /移除待处理/);
  assert.match(markdown(continued), /前轮参考（候选 B）.*评审乙.*核对替代操作/);
  assert.equal(continueReview(continued, { ...next, afterLabel: '候选 D' }).priorDecisions[1].fromLabel, '候选 B');
  assert.equal(continueReview(continued, { ...next, after: baseline, afterLabel: '候选 D' }).priorDecisions, undefined);
  assert.throws(() => continueReview(previous, { ...next, before: candidate }), /保留原评审的基线/);
  assert.throws(() => continueReview(previous, { ...next, afterLabel: '候选 B' }), /不同的版本名称/);
  assert.throws(() => validate({
    ...continued,
    priorDecisions: [...continued.priorDecisions, continued.priorDecisions[0]],
  }), /前轮处置参考无效/);
});

test('本轮待处理的规则可追溯至验收及接续快照', () => {
  const { audit, markdown, readTable } = require('../../acceptance-audit/audit');
  const history = require('../../acceptance-audit/scope-history');
  const rule = [
    '| 编号 | 规则 | 状态 |',
    '| --- | --- | --- |',
    '| BR-01 | 保存后查看回执 | 已确认 |',
    '| BR-02 | 打开归档 | 已确认 |',
  ].join('\n');
  function inspect(state) {
    const review = {
      ...bundle,
      before: rule,
      after: rule.replace('保存后查看回执', '保存并重开回执'),
      decisions: state ? [{ key: 'id:BR-01', state, owner: '评审人', note: '核对实际回执' }] : [],
    };
    const data = {
      requirements: requirementsCSV(review, 'delivery-2').text,
      cases: 'case_id,requirement_id,scenario\nC1,BR-01,重开\nC2,BR-02,打开',
      runs: 'case_id,version,result,evidence\nC1,delivery-2,passed,记录甲\nC2,delivery-2,passed,记录乙',
    };
    const result = audit(data, 'delivery-2');
    return { data, result, snapshot: history.validate(history.snapshot(data, result)) };
  }
  for (const state of [undefined, '需修改', '待核对']) {
    const { data, result } = inspect(state);
    const disposition = state || '待核对';
    const [changed, unchanged] = readTable('requirements', data.requirements);
    assert.equal(changed.source_status, '已确认');
    assert.equal(changed.review_disposition, disposition);
    assert.equal(unchanged.review_disposition, '');
    assert.equal(result.evidenced, 1);
    assert.equal(result.trace[0].state, '通过');
    assert.equal(result.trace[0].tableEvidenced, false);
    assert.deepEqual(result.issues.map(({ rule, id, line }) => [rule, id, line]), [
      ['本轮评审待处理', 'BR-01', 2],
    ]);
    assert.match(markdown(result), new RegExp('已确认.*本轮评审 ' + disposition));
  }
  const before = inspect('需修改');
  const after = inspect('接受变更');
  assert.equal(after.result.evidenced, 2);
  const changes = history.compare(before.snapshot, after.snapshot);
  assert.deepEqual(changes.entries.find((entry) => entry.id === 'BR-01').changes, [
    '本轮评审处置变化',
  ]);
  assert.match(history.markdown(changes), /本轮评审 需修改.*本轮评审 接受变更/);
});
test('无编号时给出操作提示，表格标题保留一次且防止公式求值', () => {
  assert.throws(() => requirementsCSV({ ...bundle, after: '# 没有编号' }), /没有带稳定编号/);
  const r = requirementsCSV({
    ...bundle,
    after: '| 编号 | 规则 |\n| --- | --- |\n| BR-01 | =1+1 |',
  });
  assert.ok(r.text.includes('"BR-01","\'=1+1"'));
});

test('注释草稿不进入验收需求，旧评审能保留当时的处置记录', () => {
  const { audit, readTable } = require('../../acceptance-audit/audit');
  const archived = [
    '<!-- 历史草稿',
    '## [R-OLD] 旧入口',
    '| 编号 | 规则 | 状态 |',
    '| --- | --- | --- |',
    '| R-TABLE | 导出草稿 | 已确认 |',
    '-->',
  ];
  const active = '## [R-LIVE] 继续保存草稿\n原内容可以查看。';
  const data = {
    ...bundle,
    before: active,
    after: [...archived, active].join('\n'),
    decisions: [{ key: 'id:R-OLD', state: '需修改', owner: '评审人', note: '曾经核对过旧入口' }],
  };
  const requirements = requirementsCSV(data).text;
  assert.deepEqual(validate(data), []);
  assert.deepEqual(
    readTable('requirements', requirements).map((r) => [r.requirement_id, r.source_line]),
    [['R-LIVE', '7']]
  );
  assert.doesNotMatch(requirements, /review_disposition/);
  assert.equal(data.decisions[0].key, 'id:R-OLD');
  const result = audit({
    requirements,
    cases: 'case_id,requirement_id,scenario\nC1,R-LIVE,从清单继续编辑',
    runs: 'case_id,version,result,evidence\nC1,v2,passed,接收方复验记录',
  }, 'v2');
  assert.equal(result.evidenced, 1);
  assert.deepEqual(result.issues, []);
  const repeated = requirementsCSV({
    ...data,
    decisions: [],
    after: data.after.replace('R-OLD', 'R-LIVE'),
  }).text;
  assert.deepEqual(readTable('requirements', repeated).map((r) => r.requirement_id), ['R-LIVE']);
});

test('编号和标题相同的正文修改仍出现在换版续验报告中', () => {
  const Audit = require('../../acceptance-audit/audit');
  const History = require('../../acceptance-audit/scope-history');
  const rule = '# [R1] 查看退回原因\n';
  const round = (before, after, version) => {
    const review = {
      ...bundle,
      before: rule + before,
      after: rule + after,
      decisions: [{ key: 'id:R1', state: '接受变更', owner: '评审人', note: '核对本轮实际内容' }],
    };
    const data = {
      requirements: requirementsCSV(review, version).text,
      cases: 'case_id,requirement_id,scenario\nC1,R1,从清单打开详情',
      runs: 'case_id,version,result,evidence\nC1,' + version + ',passed,走查记录',
    };
    const result = Audit.audit(data, version);
    assert.equal(result.evidenced, 1);
    assert.match(Audit.markdown(result), /R1.*评审变更 修改/);
    return History.snapshot(data, result);
  };
  const b = round('显示上次原因', '显示本次原因', 'B');
  const c = round('显示本次原因', '显示本次原因和校对时间', 'C');
  assert.deepEqual(History.compare(b, b).entries[0].changes, []);
  const change = History.compare(b, c);
  assert.deepEqual(change.entries[0].changes, ['本轮评审记录修改']);
  assert.match(History.markdown(change), /R1.*本轮评审记录修改/);
});

test('仅有编号的标题按首行正文导出，注释或围栏示例不能充当需求说明', () => {
  const { readTable, audit } = require('../../acceptance-audit/audit');
  const after = '# [R1]\n<!-- 待确认草稿 -->\n~~~\n历史示例\n~~~';
  const outline = { ...bundle, before: after, after };
  const empty = requirementsCSV(outline).text;
  assert.equal(readTable('requirements', empty)[0].title, '');
  const result = audit({
    requirements: empty,
    cases: 'case_id,requirement_id,scenario\nC1,R1,打开详情',
    runs: 'case_id,version,result,evidence\nC1,v2,passed,执行记录',
  }, 'v2');
  assert.equal(result.evidenced, 0);
  assert.ok(result.issues.some((item) => item.id === 'R1' && item.rule === '说明缺失'));
  const withText = after + '\n补充说明保留原值。';
  const filled = requirementsCSV({ ...outline, before: withText, after: withText }).text;
  assert.equal(readTable('requirements', filled)[0].title, '补充说明保留原值。');
});
