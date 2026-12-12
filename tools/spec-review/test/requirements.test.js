'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { requirementsCSV } = require('../review');
const before = '# 规则\n## [R1] 未变化';
const after = before + '\n## [R2] 含有,逗号与"引号"\n\n# 附录';
const bundle = { schema: 1, before, after, beforeLabel: 'v1', afterLabel: 'v2', decisions: [] };
test('整个本版的稳定编号被导出，保持 BOM、转义和原文行号', () => {
  const r = requirementsCSV(bundle);
  assert.equal(r.count, 2);
  assert.equal(r.text.charCodeAt(0), 0xfeff);
  assert.ok(r.text.includes('"R1","未变化","2","v2"'));
  assert.ok(r.text.includes('"R2","含有,逗号与""引号""","3","v2"'));
});
test('无编号时给出操作提示，表格标题保留一次且防止公式求值', () => {
  assert.throws(() => requirementsCSV({ ...bundle, after: '# 没有编号' }), /没有带稳定编号/);
  const r = requirementsCSV({
    ...bundle,
    after: '| 编号 | 规则 |\n| --- | --- |\n| BR-01 | =1+1 |',
  });
  assert.ok(r.text.includes('"BR-01","\'=1+1"'));
});
