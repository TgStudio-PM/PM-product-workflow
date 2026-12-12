'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readCSV, audit, markdown } = require('../audit');
const input = Object.fromEntries(
  ['requirements', 'cases', 'runs'].map((k) => [
    k,
    fs.readFileSync(path.join(__dirname, '../examples', k + '.csv'), 'utf8'),
  ])
);
test('本版依据、旧版遗漏、孤立引用逐行可定位', () => {
  const r = audit(input, 'v1.2');
  assert.deepEqual([r.covered, r.evidenced, r.selectedRuns, r.otherVersionRuns], [2, 1, 3, 1]);
  assert.deepEqual(
    r.issues.map((i) => [i.rule, i.line]),
    [
      ['缺验收用例', 4],
      ['本版未执行', 4],
      ['需求引用无效', 5],
      ['缺执行依据', 3],
      ['尚未通过', 5],
    ]
  );
  assert.match(markdown(r), /发现 5 项/);
});
test('多行、逗号、双引号、BOM 和 CRLF 保留原起始行', () => {
  assert.deepEqual(
    readCSV('\uFEFFa,b\r\n1,"x,\n""y"""\n\n2,z').map((r) => [r.line, ...r.cells]),
    [
      [1, 'a', 'b'],
      [2, '1', 'x,\n"y"'],
      [5, '2', 'z'],
    ]
  );
});
test('有歧义的结果不计入通过', () => {
  const r = audit({ ...input, runs: input.runs + 'C-01,v1.2,passed,第二条\n' }, 'v1.2');
  assert.equal(r.evidenced, 0);
  assert.equal(r.issues.filter((i) => i.rule === '本版结论重复').length, 2);
});
test('缺少列、列数不对或错误引号中止诊断', () => {
  for (const cases of [
    'case_id',
    'case_id,requirement_id,scenario\nA,B',
    'case_id,requirement_id,scenario\nA,B,"unfinished',
  ])
    assert.throws(() => audit({ ...input, cases }, 'v1.2'), /cases\.csv/);
});
test('同号需求和未标版本均可见', () => {
  const r = audit(
    {
      ...input,
      requirements: input.requirements + 'R-01,其他规则\n',
      runs: input.runs + 'C-01,,passed,说明\n',
    },
    'v1.2'
  );
  assert.equal(r.evidenced, 0);
  assert.ok(r.issues.some((i) => i.rule === '执行版本缺失'));
  assert.ok(r.issues.some((i) => i.rule === '编号重复'));
});
test('端到端完整的最小数据通过', () => {
  const r = audit(
    {
      requirements: 'title,requirement_id\n登记,A',
      cases: 'case_id,scenario,requirement_id\nB,保存,A',
      runs: 'case_id,version,result,evidence\nB,1,passed,记录1',
    },
    '1'
  );
  assert.deepEqual(r.issues, []);
  assert.equal(r.evidenced, 1);
});
