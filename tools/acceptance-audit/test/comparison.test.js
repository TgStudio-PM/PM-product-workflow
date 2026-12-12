'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { audit, markdown } = require('../audit');
function inspect(cRev, aRev, aResult, bRev, bResult, extra = '') {
  return audit(
    {
      requirements: '需求编号,需求标题\nR,保存',
      cases: '用例编号,需求编号,验收场景,路径版本\nC,R,刷新,' + cRev,
      runs:
        '用例编号,交付版本,执行结果,执行依据,路径版本,执行批次\nC,v1,' +
        aResult +
        ',旧证据,' +
        aRev +
        ',批1\nC,v2,' +
        bResult +
        ',新证据,' +
        bRev +
        ',批2' +
        extra,
    },
    'v2',
    'v1'
  );
}
test('两版相同路径的通过和失败按实际记录对照', () => {
  const r = inspect('hash', 'hash', '失败', 'hash', '通过'),
    [c] = r.comparison.entries;
  assert.equal(c.match, '相同路径版本');
  assert.equal(c.observation, '本版复验通过');
  assert.equal(c.after.runId, '批2');
  assert.equal(r.evidenced, 1);
  assert.match(markdown(r), /旧证据/);
});
test('同号不同路径不推断回归，本版实际运行不匹配不计入有依据的通过', () => {
  const r = inspect('hash2', 'hash1', '失败', 'hash1', '通过');
  assert.equal(r.evidenced, 0);
  assert.ok(r.issues.some((i) => i.rule === '执行路径版本不符'));
  assert.equal(r.comparison.entries[0].observation, '路径版本不同或缺失');
});
test('普通人工表按编号展示，重复结论明确待核对', () => {
  const plain = inspect('', '', '通过', '', '失败');
  assert.equal(plain.comparison.entries[0].match, '按用例编号');
  assert.equal(plain.comparison.entries[0].observation, '本版出现失败');
  const dup = inspect('', '', '失败', '', '通过', '\nC,v1,失败,重复,,批3');
  assert.equal(dup.comparison.entries[0].observation, '结论重复，待核对');
});
test('同版比较被拒绝', () => {
  assert.throws(() => audit({}, 'v1', 'v1'), /版本相同/);
});
test('两版执行对照保留原结论，需求版本不适用时提示核对本版依据', () => {
  const r = audit({
    requirements: 'requirement_id,title,version\nR,保存,v1',
    cases: 'case_id,requirement_id,scenario,case_revision\nC,R,刷新,hash',
    runs: 'case_id,version,result,evidence,case_revision\nC,v1,failed,旧证据,hash\nC,v2,passed,新证据,hash',
  }, 'v2', 'v1');
  assert.equal(r.evidenced, 0);
  assert.equal(r.comparison.entries[0].after.result, 'passed');
  assert.equal(r.comparison.entries[0].observation, '本版通过依据待核对');
  assert.match(markdown(r), /本版通过依据待核对/);
});
