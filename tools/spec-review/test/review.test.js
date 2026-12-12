'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse, compare, validate, markdown, checkRules } = require('../review');
const read = (file) => fs.readFileSync(path.join(__dirname, '../examples', file), 'utf8');
const base = {
  schema: 1,
  beforeLabel: '初评',
  afterLabel: '复审',
  before: read('baseline.md'),
  after: read('current.md'),
  decisions: [],
};
test('影响核对给出旧版移除、新版增加与未动上下文的原文行', () => {
  const before = '# [R1] 交接\n管理员拥有入口。\n可导出附件。\n草稿暂存。';
  const after = '# [R1] 交接\n管理员拥有入口。\n改为打印。\n草稿暂存。';
  const change = compare(before, after)[0];
  const evidence = require('../review').impactEvidence(change);
  const roles = evidence.find((r) => r.area === '角色与操作入口').lines;
  assert.ok(roles.length && roles.every((l) => !l.changed && l.line === 2));
  const delivery = evidence.find((r) => r.area === '交付物与可见范围').lines;
  assert.deepEqual(
    delivery.map((l) => [l.side, l.line, l.changed]),
    [
      ['before', 3, true],
      ['after', 3, true],
    ]
  );
  assert.match(markdown({ ...base, before, after }), /基线 · 变更行　L3/);
});
test('虚构版本有增删改三项，保留准确的变更原文位置', () => {
  const changes = validate(base);
  assert.deepEqual(
    changes.map((c) => [c.key, c.kind]),
    [
      ['id:P-11', '修改'],
      ['id:P-14', '新增'],
      ['id:P-13', '移除'],
    ]
  );
  const first = changes[0];
  assert.equal(first.before.start, 3);
  assert.equal(first.after.start, 3);
  assert.ok(first.impacts.some((r) => r.area === '字段与存量数据' && r.hits.includes('必填')));
  assert.equal(changes[1].before, null);
  assert.equal(changes[2].after, null);
});
test('显式编号支持跨章移动，显示改名和路径差异', () => {
  const changes = compare('# A\n## [R1] 名称\n正文', '# B\n## [R1] 新名称\n正文');
  const moved = changes.find((c) => c.key === 'id:R1');
  assert.deepEqual(moved.before.path, ['A', '名称']);
  assert.deepEqual(moved.after.path, ['B', '新名称']);
});
test('同名子节在不同章节可区分，重复编号和路径会拒绝', () => {
  assert.equal(parse('# A\n## 入口\n# B\n## 入口').length, 4);
  assert.throws(() => parse('# [R1] A\n# [R1] B'), /重复/);
  assert.throws(() => parse('# A\n## 入口\n## 入口'), /重名/);
});
test('围栏里看似标题的代码行留在正文，较短围栏不关闭', () => {
  const four = '`'.repeat(4),
    three = '`'.repeat(3);
  const data = parse(
    ['# 初始', four + 'js', '# 代码', three, '# 仍是代码', four, '# 下一项'].join('\n')
  );
  assert.equal(data.length, 2);
  assert.match(data[0].body, /仍是代码/);
  assert.equal(data[1].start, 7);
});
test('前言、无标题文本、Windows 换行可用', () => {
  assert.equal(parse('前言\r\n# 内容')[0].key, '@preamble');
  assert.deepEqual(compare('仅正文\r\n', '仅正文\n'), []);
});
test('自定义核对问题可替换，重复规则会拒绝', () => {
  const r = { area: '角色', keywords: ['管理员'], question: '谁能导出？' };
  assert.throws(() => checkRules([r, r]), /唯一/);
  assert.equal(compare(base.before, base.after, [r])[1].impacts[0].question, r.question);
});
test('无效处置拒绝导入，Markdown 包含新旧文本与责任人', () => {
  const d = { key: 'id:P-11', state: '需修改', owner: '编辑', note: '复验历史草稿保存' };
  assert.match(markdown({ ...base, decisions: [d] }), /负责人　编辑/);
  assert.match(markdown({ ...base, decisions: [d] }), /提交时备注选填/);
  for (const decisions of [[{ ...d, owner: '' }], [{ ...d, key: '旧条款' }], [d, d]])
    assert.throws(() => validate({ ...base, decisions }), /处置/);
});
