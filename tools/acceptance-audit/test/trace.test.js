'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { audit, markdown } = require('../audit');
const data = {
  requirements: '需求编号,需求标题\n01,归还样书\n02,释放副本',
  cases: '用例编号,需求编号,验收场景\nC1,01,登记归还',
  runs: '用例编号,交付版本,执行结果,执行依据\nC1,v2,通过,见复验记录\nC1,v1,失败,缺少签收',
};
test('中文表头逐条追溯通过依据，旧版证据独立', () => {
  const r = audit(data, 'v2');
  assert.equal(r.evidenced, 1);
  assert.equal(r.trace.length, 2);
  assert.deepEqual(r.trace[0], {
    requirementId: '01',
    requirementTitle: '归还样书',
    requirementLine: 2,
    caseId: 'C1',
    caseLine: 2,
    scenario: '登记归还',
    state: '通过',
    runLines: [2],
    evidence: '见复验记录',
    otherVersions: ['v1'],
    tableEvidenced: true,
  });
  assert.equal(r.trace[1].state, '缺验收用例');
  assert.match(markdown(r), /见复验记录/);
});
test('含糊需求不串行，含糊用例不认领运行记录', () => {
  const r = audit(
    {
      ...data,
      requirements: data.requirements + '\n01,另一个',
      cases: data.cases + '\nC1,02,另一场景',
    },
    'v2'
  );
  assert.equal(r.evidenced, 0);
  assert.equal(r.trace[0].requirementLine, null);
  assert.equal(r.trace[0].state, '用例编号无效');
  assert.deepEqual(r.trace[1].runLines, []);
});
test('同版多结果时列举行号，保留依据待选', () => {
  const r = audit({ ...data, runs: data.runs + '\nC1,v2,阻塞,记录B' }, 'v2');
  assert.deepEqual(r.trace[0].runLines, [2, 4]);
  assert.equal(r.trace[0].evidence, '');
});
test('中英文别名冲突有明确错误', () => {
  assert.throws(
    () => audit({ ...data, cases: 'case_id,用例编号,需求编号,验收场景' }, 'v2'),
    /列名重复/
  );
});
