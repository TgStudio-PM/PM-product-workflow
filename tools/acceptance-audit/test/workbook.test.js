'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  { source, suggest, headerRow } = require('../workbook');
const { audit, readTable } = require('../audit');
const sheet = {
  sheet: '验收范围',
  data: [['演练标题'], [], ['需求编号', '需求标题', null], [], ['001', '保存\n记录', null]],
};
test('建议的表头和原工作表数据位置准确', () => {
  assert.equal(headerRow(sheet, 'requirements'), 3);
  const data = source('演练.xlsx', sheet, 3);
  assert.deepEqual(data.rows, [
    { line: 3, cells: ['需求编号', '需求标题'] },
    { line: 5, cells: ['001', '保存\n记录'] },
  ]);
  assert.equal(data.name, '演练.xlsx / 验收范围');
});
test('两个兼容工作表不猜测，标准工作表名优先', () => {
  const copy = { ...sheet, sheet: '旧验收范围' };
  assert.equal(suggest([sheet, copy], 'requirements'), null);
  assert.equal(suggest([sheet, { ...copy, sheet: '需求清单' }], 'requirements').index, 1);
});
test('工作簿的空白间隔列保留，问题仍指向原行', () => {
  const header = ['需求编号', '需求标题', null, null, '说明'];
  const workbook = {
    ...sheet,
    data: [[], [], [], header, ['R1', '打开入口', null, null, '备注'], [], [], ['R2']],
  };
  const requirements = source('演练.xlsx', workbook, 4);
  const result = audit({
    requirements,
    cases: 'case_id,requirement_id,scenario\nC1,R1,打开入口',
    runs: 'case_id,version,result,evidence\nC1,v1,passed,验收记录',
  }, 'v1');
  assert.equal(result.evidenced, 1);
  assert.deepEqual(result.issues.map(({ rule, id, file, line }) => [rule, id, file, line]), [
    ['说明缺失', 'R2', '演练.xlsx / 验收范围', 8],
  ]);
  header[2] = 'title';
  assert.throws(() => readTable('requirements', source('演练.xlsx', workbook, 4)), /列名重复/);
});
test('超出表头的非空格子或非法表头行报告原表', () => {
  assert.throws(
    () => source('a.xlsx', { ...sheet, data: [['编号'], ['A', '多余']] }, 1),
    /第 2 行/
  );
  assert.throws(() => source('a.xlsx', sheet, 0), /表头行/);
});
