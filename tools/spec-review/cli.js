#!/usr/bin/env node
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const Review = require('./review');
const git = promisify(execFile);
const help = `需求条款变更评审 · 命令行
  node cli.js files <基线.md> <本版.md> [选项]
  node cli.js git <本地仓库> <基线提交或标签> <本版提交或标签> <仓库内路径> [选项]
  node cli.js report <评审.json> [--format md|bundle|csv] [--out 文件]

--format md|bundle|csv   Markdown 评审稿、供页面继续评审的 JSON、或本版需求 CSV
--out 文件              默认将内容输出至标准输出。指定文件时默认新建。
--replace               允许替换输出文件
--before-label 名称     覆盖基线名称
--after-label 名称      覆盖本版名称
--delivery-version 版本  只设置 CSV 的交付版本，供验收诊断匹配
--before-path 相对路径   git 模式下使用改名前的基线路径
--checks 清单.json      导入页面导出的既有决定核对清单
--rules 规则.json       导入影响关键词规则数组

git 模式只读取已有本地对象，不切换分支。两版均应包含指定文档。`;
function options(argv, command) {
  const result = { format: 'md', replace: false };
  const allowed = new Set(['format', 'out', 'delivery-version']);
  if (command !== 'report')
    for (const name of ['before-label', 'after-label', 'rules', 'checks']) allowed.add(name);
  if (command === 'git') allowed.add('before-path');
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].slice(2);
    if (!argv[i].startsWith('--') || seen.has(key)) throw Error('未知或重复的选项 ' + argv[i]);
    seen.add(key);
    if (key === 'replace') {
      result.replace = true;
      continue;
    }
    if (!allowed.has(key) || !argv[i + 1] || argv[i + 1].startsWith('--'))
      throw Error('请核对选项 ' + argv[i]);
    result[key] = argv[++i];
  }
  if (!['md', 'bundle', 'csv'].includes(result.format))
    throw Error('输出格式须为 md、bundle 或 csv');
  if (result['delivery-version'] !== undefined &&
      (result.format !== 'csv' || !result['delivery-version'].trim()))
    throw Error('--delivery-version 需要非空交付版本与 --format csv');
  if (result.replace && !result.out) throw Error('--replace 需要指定 --out');
  return result;
}
function decode(buffer) {
  return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, '');
}
async function fileText(filename) {
  return decode(await fs.readFile(filename));
}
async function gitText(repo, args) {
  const { stdout } = await git('git', ['-C', repo, ...args], {
    encoding: 'buffer',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  return decode(stdout);
}
async function sourceAt(repo, ref, relative) {
  if (!ref || ref.startsWith('-') || /[\u0000-\u001f]/.test(ref)) throw Error('提交引用有误');
  if (
    !relative ||
    path.isAbsolute(relative) ||
    relative.includes('\\') ||
    relative.split('/').some((s) => !s || s === '.' || s === '..') ||
    /[\u0000-\u001f]/.test(relative)
  )
    throw Error('文档请使用仓库内的相对路径和正斜线');
  let commit;
  try {
    commit = (
      await gitText(repo, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'])
    ).trim();
  } catch {
    throw Error('无法在本地仓库解析提交 ' + ref);
  }
  const tree = await gitText(repo, [
    '--literal-pathspecs',
    'ls-tree',
    '-z',
    commit,
    '--',
    relative,
  ]);
  if (!/^100(?:644|755) blob /.test(tree))
    throw Error(ref + ' 中找不到普通文件 ' + relative + '。若文件改名，请使用 --before-path');
  const text = await gitText(repo, ['cat-file', 'blob', commit + ':' + relative]);
  return { commit, path: relative, text };
}
async function output(file, text, replace, inputs) {
  if (!file) {
    process.stdout.write(text);
    return;
  }
  const normalized = async (f) => {
    const resolved = await fs.realpath(f).catch((e) => {
      if (e.code === 'ENOENT') return path.resolve(f);
      throw e;
    });
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const dest = await normalized(file);
  for (const input of inputs)
    if (input && (await normalized(input)) === dest) throw Error('输出不能覆盖输入材料');
  if (!replace) {
    await fs.writeFile(file, text, { encoding: 'utf8', flag: 'wx' });
    return;
  }
  const tmp = path.join(
    path.dirname(path.resolve(file)),
    '.spec-' + require('node:crypto').randomUUID() + '.tmp'
  );
  try {
    await fs.writeFile(tmp, text, { flag: 'wx' });
    await fs.rename(tmp, file);
  } finally {
    await fs.unlink(tmp).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }
}
async function main(argv) {
  const command = argv[0];
  if (!command || command === '-h' || command === '--help') {
    console.log(help);
    return;
  }
  const argc = { files: 2, git: 4, report: 1 }[command];
  if (!Number.isInteger(argc)) throw Error('未知命令 ' + command);
  if (argv.length < argc + 1) throw Error('命令参数不足，请查看 --help');
  const args = argv.slice(1, 1 + argc),
    opts = options(argv.slice(1 + argc), command);
  const inputs = [opts.rules, opts.checks].filter(Boolean);
  let bundle;
  if (command === 'report') {
    bundle = JSON.parse(await fileText(args[0]));
    inputs.push(args[0]);
  } else {
    let before, after, beforeLabel, afterLabel, provenance;
    if (command === 'files') {
      [before, after] = await Promise.all(args.map(fileText));
      beforeLabel = '基线 · ' + path.basename(args[0]);
      afterLabel = '本版 · ' + path.basename(args[1]);
      inputs.push(...args);
    } else {
      const [repo, from, to, afterPath] = args;
      const [a, b] = await Promise.all([
        sourceAt(repo, from, opts['before-path'] || afterPath),
        sourceAt(repo, to, afterPath),
      ]);
      before = a.text;
      after = b.text;
      beforeLabel = '基线 ' + from + ' · ' + a.commit.slice(0, 12);
      afterLabel = '本版 ' + to + ' · ' + b.commit.slice(0, 12);
      provenance = {
        kind: 'git',
        before: { commit: a.commit, path: a.path },
        after: { commit: b.commit, path: b.path },
      };
      inputs.push(path.join(repo, a.path), path.join(repo, b.path));
    }
    bundle = {
      schema: 1,
      before,
      after,
      beforeLabel: opts['before-label'] || beforeLabel,
      afterLabel: opts['after-label'] || afterLabel,
      decisions: [],
    };
    if (provenance) bundle.provenance = provenance;
    if (opts.rules) bundle.rules = Review.checkRules(JSON.parse(await fileText(opts.rules)));
    if (opts.checks) {
      const pack = JSON.parse(await fileText(opts.checks));
      if (pack?.schema !== 1) throw Error('核对清单版本不支持');
      bundle.checks = Review.validateChecks(pack.checks);
    }
  }
  Review.validate(bundle);
  const csv = opts.format === 'csv' ? Review.requirementsCSV(bundle, opts['delivery-version']) : null;
  const result =
    opts.format === 'bundle'
      ? JSON.stringify(bundle, null, 2) + '\n'
      : csv?.text ?? Review.markdown(bundle);
  await output(opts.out, result, opts.replace, inputs);
  if (csv?.notice) console.error(csv.notice);
}
if (require.main === module)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
module.exports = { main };
