'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { evaluateChecks, validate, markdown } = require('../review');
const c = {
  id: 'g1',
  clauseId: 'R1',
  expect: 'present',
  phrase: '历史草稿可保存',
  basis: '复评决定 02',
};
const bundle = {
  schema: 1,
  beforeLabel: 'A',
  afterLabel: 'B',
  decisions: [],
  before: '# 录入\n## [R1] 保存\n旧稿需重填',
  after: '# 录入\n## [R1] 保存\n历史草稿可保存',
  checks: [c],
};
test('按指定编号核对新增原文，结果包含决定和准确命中行', () => {
  const [r] = evaluateChecks(bundle);
  assert.equal(r.before.state, '未找到指定表述');
  assert.equal(r.after.state, '符合文本条件');
  assert.equal(r.after.lines[0].line, 3);
  assert.match(markdown(bundle), /L3　历史草稿可保存/);
});
test('条款消失不能当成成功排除，重复路径保持待核对', () => {
  const absent = { ...c, expect: 'absent', phrase: '旧稿需重填' };
  const [r] = evaluateChecks({ ...bundle, after: '# 无对应条款', checks: [absent] });
  assert.equal(r.before.matched, false);
  assert.equal(r.after.state, '目标条款缺失');
  const [duplicate] = evaluateChecks({
    ...bundle,
    after: '# [X] 同名\n# [Y] 同名',
    checks: [{ id: 'g2', headingPath: ['同名'], expect: 'absent', phrase: 'x', basis: '决定' }],
  });
  assert.equal(duplicate.after.state, '标题路径重名');
});
test('逐行规则表不串到表头或相邻编号', () => {
  const doc =
    '| 编号 | 规则 | 状态 |\n| --- | --- | --- |\n| R1 | 保存 | 已确认 |\n| R2 | 必填 | 待确认 |';
  const [r] = evaluateChecks({
    ...bundle,
    before: doc,
    after: doc,
    checks: [{ ...c, phrase: '必填' }],
  });
  assert.equal(r.after.lines.length, 0);
});
test('损坏核对清单和相同核对项编号会拒绝', () => {
  for (const checks of [
    [c, c],
    [{ ...c, basis: '' }],
    [{ ...c, headingPath: ['x'] }],
    [{ ...c, phrase: '两\n行' }],
  ])
    assert.throws(() => validate({ ...bundle, checks }));
});
test('正文模式列出围栏示例的命中行，旧清单保持原范围', () => {
  const text = [
    '# [R1] 保存',
    '采用新保存流程。',
    '~~~~markdown',
    '历史草稿可保存',
    '~~~',
    '历史草稿可保存',
    '~~~~',
    '后续说明',
  ].join('\n');
  const data = {
    ...bundle,
    before: text,
    after: text,
    checks: [{ ...c, searchIn: 'requirement' }],
  };
  const side = evaluateChecks(data)[0].after;
  assert.equal(side.matched, false);
  assert.deepEqual(
    side.ignored.map((s) => s.line),
    [4, 6]
  );
  assert.match(markdown(data), /范围外 · 围栏示例 · L4/);
  const [full] = evaluateChecks({ ...data, checks: [c] });
  assert.equal(full.after.matched, true);
});
test('依据列的旧口径和子规则行不满足正文核对，转义竖线按实际单元格文字检查', () => {
  const doc = [
    '# [A] 业务规则',
    '本轮依据如下。',
    '',
    '| 编号 | 依据 | 规则 |',
    '| --- | --- | --- |',
    '| R1 | 旧决定：历史草稿可保存 | A\\|B 需要另存 |',
  ].join('\n');
  const data = { ...bundle, before: doc, after: doc, checks: [{ ...c, searchIn: 'requirement' }] };
  const state = (check) =>
    evaluateChecks({ ...data, checks: [{ ...data.checks[0], ...check }] })[0].after;
  assert.equal(state({}).ignored[0].reason, '规则之外的列');
  assert.equal(state({ clauseId: 'A' }).ignored[0].reason, '按编号单列的规则表');
  assert.equal(state({ phrase: 'A|B' }).lines[0].line, 6);
  assert.equal(state({ expect: 'absent' }).matched, true);
  assert.equal(state({ searchIn: 'all' }).matched, true);
  assert.throws(() => state({ searchIn: 'typo' }), /范围/);
});
test('完整范围识别含转义分隔符的依据并保留原始行', () => {
  const text = '# [A] 规则\n| 编号 | 规则 | 依据 |\n| --- | --- | --- |\n| R1 | 保存 | A\\|B |';
  const c = { id: 'g1', clauseId: 'R1', expect: 'absent', phrase: 'A|B', basis: '旧决定退出' };
  const review = { ...bundle, before: text, after: text.replace('保存', '校对后保存') };
  for (const clauseId of ['A', 'R1']) {
    const checks = (searchIn) => [{ ...c, clauseId, searchIn }];
    const full = evaluateChecks({ ...review, checks: checks('all') })[0].after;
    assert.equal(full.state, '仍有待移除表述');
    assert.deepEqual(full.lines, [{ line: 4, text: '| R1 | 校对后保存 | A\\|B |' }]);
    const main = evaluateChecks({ ...review, checks: checks('requirement') })[0].after;
    assert.equal(main.matched, true);
    assert.equal(main.ignored[0].line, 4);
  }
  assert.match(markdown({ ...review, checks: [{ ...c, searchIn: 'all' }] }), /仍有待移除表述.*4/);
});

test('正文核对区分注释、代码示例和可见文案', () => {
  const before = '# [R1] 保存\n前轮文案。';
  const after = [
    '# [R1] 保存',
    '本轮文案。',
    '<!-- 历史草稿可保存',
    '## [OLD] 备用条款',
    '历史草稿可保存',
    '-->',
    '~~~md',
    '<!-- 历史草稿可保存',
    '~~~',
  ].join('\n');
  const data = { ...bundle, before, after, checks: [{ ...c, expect: 'absent', searchIn: 'requirement' }] };
  const [finding] = evaluateChecks(data);
  assert.equal(finding.after.matched, true);
  assert.deepEqual(finding.after.ignored.map((hit) => [hit.line, hit.reason]), [
    [3, 'Markdown 注释'], [5, 'Markdown 注释'], [8, '围栏示例'],
  ]);
  const [change] = validate(data);
  assert.equal(change.key, 'id:R1');
  const [full] = evaluateChecks({ ...data, checks: [{ ...data.checks[0], searchIn: 'all' }] });
  assert.equal(full.after.matched, false);
  assert.match(markdown(data), /范围外 · Markdown 注释 · L5/);
});
