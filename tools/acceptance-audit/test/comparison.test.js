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
  const r = inspect('new-path', 'old-run-path', '失败', 'current-run-path', '通过');
  assert.equal(r.evidenced, 0);
  assert.ok(r.issues.some((i) => i.rule === '执行路径版本不符'));
  assert.equal(r.comparison.entries[0].observation, '路径版本不同或缺失');
  assert.match(
    markdown(r),
    /执行路径 old-run-path.*执行路径 current-run-path.*路径版本不同或缺失.*当前用例路径 new-path/
  );
});
test('普通人工表按编号展示，重复结论明确待核对', () => {
  const plain = inspect('', '', '通过', '', '失败');
  assert.equal(plain.comparison.entries[0].match, '按用例编号');
  assert.equal(plain.comparison.entries[0].observation, '本版出现失败');
  const dup = inspect('路径乙', '路径甲', '失败', '路径乙', '通过',
    '\nC,v1,通过,历史另批,路径甲,批3\nC,v2,失败,接收方复验失败,路径甲,批4');
  const [entry] = dup.comparison.entries;
  assert.equal(entry.observation, '结论重复，待核对');
  assert.equal(dup.evidenced, 0);
  assert.equal(dup.trace[0].state, '执行结论重复');
  assert.deepEqual(dup.trace[0].duplicateRuns, entry.after.duplicateRuns);
  assert.match(markdown(dup), /执行表行 3 · 通过 · 批次 批2 · 执行路径 路径乙 · 新证据/);
  assert.match(markdown(dup), /执行表行 5 · 失败 · 批次 批4 · 执行路径 路径甲 · 接收方复验失败/);
  assert.match(markdown(dup), /执行表行 4 · 通过 · 批次 批3 · 执行路径 路径甲 · 历史另批/);
});
test('同版比较被拒绝', () => {
  assert.throws(() => audit({}, 'v1', 'v1'), /版本相同/);
});
test('上轮缺记录时，仍按本轮实际执行结论列出待续验项', () => {
  const outcomes = [
    ['existing', 'passed', '两版记录均通过'],
    ['new-fail', 'failed', '本版失败待核对'],
    ['new-block', 'blocked', '本版待继续执行'],
    ['new-pending', 'pending', '本版待继续执行'],
    ['new-pass', 'passed', '仅本版有记录'],
  ];
  const result = audit({
    requirements: 'requirement_id,title\nR1,核对归档',
    cases: 'case_id,requirement_id,scenario\n' +
      outcomes.map(([id]) => id + ',R1,核对归档条目').join('\n'),
    runs: 'case_id,version,result,evidence\nexisting,v1,passed,旧记录\n' +
      outcomes.map(([id, state]) => [id, 'v2', state, '本轮记录'].join(',')).join('\n'),
  }, 'v2', 'v1');
  assert.equal(result.comparison.baselineRuns, 1);
  assert.deepEqual(
    result.comparison.entries.map(({caseId, after, observation}) => [caseId, after.result, observation]),
    outcomes
  );
  assert.match(markdown(result), /new-fail.*本版失败待核对/);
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
