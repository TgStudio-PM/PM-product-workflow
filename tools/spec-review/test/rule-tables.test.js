'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { parse, compare } = require('../review');
const header = '| 编号 | 规则 | 状态 | 适用范围 | 依据 | 最近变更日期 |';
const divider = '| --- | --- | --- | --- | --- | --- |';
const rowA = '| BR-001 | 退回时保留旧记录 | 待确认 | 借阅 | 走查 | 12-01 |';
const rowB = '| BR-002 | 管理员可导出 | 已确认 | 借阅 | 访谈 | 12-02 |';
const doc = (...rows) =>
  [
    '# 业务规则',
    '',
    '以下为本轮规则。',
    '',
    header,
    divider,
    ...rows,
    '',
    '## 冲突处理',
    '按本轮结论记录。',
  ].join('\n');
test('实际工作流的规则表依编号匹配，只列变化的行', () => {
  const base = doc(rowA, rowB),
    next = doc(rowB, rowA.replace('待确认', '已确认'));
  const c = compare(base, next);
  assert.equal(c.length, 1);
  assert.equal(c[0].key, 'id:BR-001');
  assert.equal(c[0].before.start, 7);
  assert.equal(c[0].after.start, 8);
  assert.ok(c[0].after.body.includes(rowA.replace('待确认', '已确认')));
});
test('转义竖线留在单元格，换列与重排行不产生修改', () => {
  const before = '| 编号 | 规则 |\n| --- | --- |\n| BR-01 | A\\|B |';
  const after = '规则 | 编号\n--- | ---\nA\\|B | BR-01';
  assert.deepEqual(compare(before, after), []);
});
test('围栏代码中的规则样例不提取为条款', () => {
  const text = ['# 说明', '~~~md', header, divider, rowA, '~~~'].join('\n');
  assert.equal(parse(text).length, 1);
});
test('重复编号、漏编号和错列在原文位置报告', () => {
  assert.throws(() => parse(doc(rowA, rowA)), /第 8 行/);
  assert.throws(() => parse(doc(rowA.replace('BR-001', ''))), /第 7 行/);
  assert.throws(() => parse(doc(rowA.replace(' | 走查', ''))), /第 7 行/);
});
test('同时修改表外说明与规则，会单列两项', () => {
  const before = doc(rowA);
  const changes = compare(
    before,
    before.replace('本轮规则', '本版规则').replace('待确认', '已确认')
  );
  assert.equal(changes.length, 2);
  assert.ok(changes.some((c) => c.key === 'id:BR-001'));
});
