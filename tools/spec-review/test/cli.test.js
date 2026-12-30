'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs/promises'),
  path = require('node:path'),
  os = require('node:os'),
  { execFileSync, spawnSync } = require('node:child_process');
const cli = path.resolve(__dirname, '../cli.js');
test('从改名前后两个提交读文档，与脏工作树隔离，评审结果可续作', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'spec-cli-')),
    repo = path.join(dir, 'demo');
  t.after(async () => {
    if (
      path.dirname(path.resolve(dir)) === path.resolve(os.tmpdir()) &&
      path.basename(dir).startsWith('spec-cli-')
    )
      await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.mkdir(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  const call = (...args) =>
    spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '--quiet');
  git('config', 'user.name', 'Test PM');
  git('config', 'user.email', 'pm@example.invalid');
  await fs.writeFile(path.join(repo, 'before.md'), '# [R1] 草稿\n旧说明');
  git('add', '.');
  git('commit', '-qm', 'baseline');
  const a = git('rev-parse', 'HEAD');
  git('mv', 'before.md', 'current.md');
  await fs.writeFile(path.join(repo, 'current.md'), '# [R1] 草稿\n允许继续保存');
  git('add', '.');
  git('commit', '-qm', 'current');
  const b = git('rev-parse', 'HEAD');
  await fs.writeFile(path.join(repo, 'current.md'), '本地未提交内容');
  const r = call(
    'git',
    repo,
    a,
    b,
    'current.md',
    '--before-path',
    'before.md',
    '--format',
    'bundle',
    '--out',
    'review.json'
  );
  assert.equal(r.status, 0, r.stderr);
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'review.json'), 'utf8'));
  assert.equal(saved.provenance.before.commit, a);
  assert.equal(saved.provenance.after.commit, b);
  assert.match(saved.after, /继续保存/);
  assert.equal(await fs.readFile(path.join(repo, 'current.md'), 'utf8'), '本地未提交内容');
  const md = call('report', 'review.json');
  assert.equal(md.status, 0);
  assert.ok(md.stdout.includes(a));
  assert.ok(md.stdout.includes(b));
  assert.equal(call('git', repo, a, b, 'current.md').status, 2);
  assert.equal(call('report', 'review.json', '--out', 'review.json', '--replace').status, 2);
  assert.equal(call('report', 'review.json', '--format', 'csv').status, 0);
  const delivery = call(
    'report', 'review.json', '--format', 'csv', '--delivery-version', 'release-2'
  );
  assert.equal(delivery.status, 0, delivery.stderr);
  const { audit } = require('../../acceptance-audit/audit.js');
  const acceptance = audit({
    requirements: delivery.stdout,
    cases: 'case_id,requirement_id,scenario\nC1,R1,打开草稿',
    runs: 'case_id,version,result,evidence\nC1,release-2,passed,复验记录',
  }, 'release-2');
  assert.equal(acceptance.evidenced, 0);
  assert.equal(acceptance.trace[0].state, '通过');
  assert.deepEqual(acceptance.issues.map(({ rule, id }) => [rule, id]), [['本轮评审待处理', 'R1']]);
  assert.equal(call('report', 'review.json', '--delivery-version', 'release-2').status, 2);
  const afterExport = JSON.parse(await fs.readFile(path.join(dir, 'review.json'), 'utf8'));
  assert.equal(afterExport.afterLabel, saved.afterLabel);
  saved.before += '\n\n# [R2] 已转移的打印\n打开打印';
  await fs.writeFile(path.join(dir, 'review.json'), JSON.stringify(saved));
  const warning = call('report', 'review.json', '--format', 'csv');
  assert.equal(warning.status, 0);
  assert.match(warning.stderr, /1 项编号条款移除待处理/);
  assert.doesNotMatch(warning.stdout, /R2|移除待处理/);
});
