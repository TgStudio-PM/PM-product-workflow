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
test('评审导出的空规则保留原文行和执行结论，等待补充需求说明', () => {
  const { requirementsCSV } = require('../../spec-review/review.js');
  const rule = '| 编号 | 规则 | 状态 |\n| --- | --- | --- |\n| R1 | %s | 已确认 |';
  for (const [description, expected] of [['', 0], ['允许保存草稿', 1]]) {
    const bundle = {
      schema: 1,
      beforeLabel: '初审',
      afterLabel: '复审',
      before: '# 校样规则',
      after: rule.replace('%s', description),
      decisions: [{ key: 'id:R1', state: '接受变更', owner: '评审人', note: '按本版规则复验' }],
    };
    const r = audit({
      requirements: requirementsCSV(bundle, 'v2').text,
      cases,
      runs: runs + '\nC1,v1,failed,上轮记录',
    }, 'v2', 'v1');
    assert.equal(r.covered, expected);
    assert.equal(r.evidenced, expected);
    assert.equal(r.trace[0].state, '通过');
    assert.equal(r.trace[0].sourceLine, '3');
    assert.equal(r.issues.some((i) => i.rule === '说明缺失' && i.line === 2), !expected);
    assert.equal(r.comparison.entries[0].observation,
      expected ? '本版复验通过' : '本版通过依据待核对');
  }
});
