'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { requirementsCSV, validate } = require('../review');
const before = '# 规则\n## [R1] 未变化';
const after = before + '\n## [R2] 含有,逗号与"引号"\n\n# 附录';
const bundle = { schema: 1, before, after, beforeLabel: 'v1', afterLabel: 'v2', decisions: [] };
test('整个本版的稳定编号被导出，保持 BOM、转义和原文行号', () => {
  const r = requirementsCSV(bundle);
  assert.equal(r.count, 2);
  assert.equal(r.text.charCodeAt(0), 0xfeff);
  assert.match(r.text, /review_disposition/);
  assert.ok(r.text.includes('"R1","未变化","2","v2","",""'));
  assert.ok(r.text.includes('"R2","含有,逗号与""引号""","3","v2","","待核对"'));
  assert.doesNotMatch(requirementsCSV({ ...bundle, after: before }).text, /review_disposition/);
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
