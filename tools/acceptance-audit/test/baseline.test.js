'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { audit } = require('../audit');
const cases = 'case_id,requirement_id,scenario\nC1,R1,复验保存';
const runs = 'case_id,version,result,evidence\nC1,v2,passed,本轮记录';
const inspect = (v, s) =>
  audit(
    {
      requirements: '需求编号,需求标题,交付版本,需求状态,条款原文行\nR1,保存,' + v + ',' + s + ',7',
      cases,
      runs,
    },
    'v2'
  );
test('审批状态和来源版本与实际执行结果分别保留', () => {
  const r = inspect('v1', 'Pending（待确认）');
  assert.equal(r.evidenced, 0);
  assert.equal(r.trace[0].state, '通过');
  assert.equal(r.trace[0].sourceLine, '7');
  assert.equal(r.trace[0].requirementVersion, 'v1');
  assert.deepEqual(
    r.issues.map((i) => i.rule),
    ['需求版本不匹配', '需求状态待核对']
  );
});
test('已确认规则按目标版本计数，提供版本列却缺值时提示', () => {
  for (const s of ['已确认', 'Confirmed', 'Confirmed（已确认）', 'Confirmed(已确认)'])
    assert.equal(inspect('v2', s).evidenced, 1);
  assert.equal(inspect('', '已确认').evidenced, 0);
});
