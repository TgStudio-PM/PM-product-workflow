'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { apply, suggest, decode, validate } = require('../column-map'),
  { audit } = require('../audit');
const raw = {
  requirements: '编号,名称,多余\nA,保存草稿,私有文本',
  cases: '代码,归属,路径\nC,A,刷新读取',
  runs: '代码,批次,处置,凭据\nC,B,通过,记录 1',
};
const profile = () => {
  const p = suggest(raw);
  p.tables.requirements.assign = { requirement_id: 0, title: 1 };
  p.tables.cases.assign = { case_id: 0, requirement_id: 1, scenario: 2 };
  p.tables.runs.assign = { case_id: 0, version: 1, result: 2, evidence: 3 };
  return p;
};
test('映射非标准导出表，保留源行，配置不含业务数据', () => {
  const p = profile();
  const r = audit(apply(raw, p), 'B');
  assert.equal(r.evidenced, 1);
  assert.deepEqual(r.issues, []);
  assert.equal(r.trace[0].runLines[0], 2);
  assert.ok(!JSON.stringify(p).includes('私有文本'));
});
test('换列、漏选、重复选列和错误数据行都拒绝', () => {
  const p = profile();
  assert.throws(() => apply({ ...raw, requirements: '名称,编号,多余\n保存,A,x' }, p), /表头或列序/);
  const missing = profile();
  delete missing.tables.runs.assign.result;
  assert.throws(() => validate(missing), /执行结果/);
  const dup = profile();
  dup.tables.cases.assign.scenario = 1;
  assert.throws(() => validate(dup), /重复/);
  assert.throws(() => apply({ ...raw, cases: raw.cases + '\nX,Y' }, p), /第 3 行/);
});
test('标准列可直接建议，冲突表头需要手选列位置', () => {
  const data = { ...raw, requirements: '需求编号,requirement_id,需求标题\nA,,标题' };
  const p = suggest(data);
  assert.equal(p.tables.requirements.assign.requirement_id, undefined);
  assert.equal(p.tables.requirements.assign.title, 2);
});
test('严格识别 Unicode，允许显式 GBK，非法字节不静默替换', () => {
  const original = '中文编号';
  assert.equal(decode(Buffer.from(original)).text, original);
  assert.equal(
    decode(Buffer.concat([Buffer.from([255, 254]), Buffer.from(original, 'utf16le')])).text,
    original
  );
  assert.equal(decode(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), 'gb18030').text, '中文');
  assert.throws(() => decode(Buffer.from([0xd6, 0xd0, 0xce, 0xc4])), /GB18030/);
});
