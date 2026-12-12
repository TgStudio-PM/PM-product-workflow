'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { compareLines } = require('../diff'),
  { parse } = require('../review');
function section(body) {
  return { body, bodyStart: 5, start: 4 };
}
const rebuild = (rows, key) =>
  rows
    .filter((r) => r[key])
    .map((r) => r[key].spans.map((s) => s.text).join(''))
    .join('\n');
test('两处局部改字保留共同原文与原始行号', () => {
  const a = '说明\n管理员可以修改备注，保存旧记录。\n结束',
    b = '说明\n经办人可以修改日期，保存旧记录。\n结束';
  const rows = compareLines(section(a), section(b));
  assert.equal(rows.filter((r) => r.changed).length, 1);
  assert.equal(rows[1].after.line, 6);
  assert.equal(rebuild(rows, 'before'), a);
  assert.equal(rebuild(rows, 'after'), b);
  assert.ok(rows[1].after.spans.some((s) => s.kind === 'same' && s.text.includes('可以修改')));
});
test('增删空行、相邻重复行、多段改动可以逐字还原', () => {
  const samples = ['', 'A', 'B', 'A\nB', 'A\n\nA', 'B\nA\nB', '\nB\n', '首段\n👩‍💻记录\n尾段'];
  for (const a of samples)
    for (const b of samples) {
      const rows = compareLines(section(a), section(b));
      assert.equal(rebuild(rows, 'before'), a);
      assert.equal(rebuild(rows, 'after'), b);
    }
});
test('大段替换使用有界比较，保留首尾与全部内容', () => {
  const a = '开头\n' + Array.from({ length: 700 }, (_, i) => '旧' + i).join('\n') + '\n结尾';
  const b = a.replaceAll('旧', '新'),
    rows = compareLines(section(a), section(b));
  assert.equal(rows.filter((r) => r.changed).length, 700);
  assert.equal(rebuild(rows, 'before'), a);
  assert.equal(rebuild(rows, 'after'), b);
});
test('抽取表格的表头与数据分别使用实际所在行', () => {
  const raw = '# 表\n\n| 编号 | 规则 |\n| --- | --- |\n| R1 | 初始 |\n| R2 | 改前 |';
  const a = parse(raw).find((s) => s.key === 'id:R2'),
    b = parse(raw.replace('改前', '改后')).find((s) => s.key === 'id:R2');
  const rows = compareLines(a, b);
  assert.deepEqual(
    rows.map((r) => r.before.line),
    [3, 4, 6]
  );
  assert.equal(rows[2].changed, true);
});
test('文档前言从第一行定位，单侧新增保留编号', () => {
  const p = parse('第一行\n第二行')[0],
    r = compareLines(null, p);
  assert.deepEqual(
    r.map((row) => row.after.line),
    [1, 2]
  );
  assert.ok(r.every((row) => row.before === null));
});
