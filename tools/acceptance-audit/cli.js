#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { audit, markdown } = require('./audit.js');
const columns = require('./column-map.js');
const history = require('./scope-history.js');
const [dir, version, ...options] = process.argv.slice(2);
const format = options.length && !options[0].startsWith('--') ? options.shift() : 'md';
const flags = new Map();
const evidenceDirs = [];
let valid = true;
for (let i = 0; i < options.length; i += 2) {
  const key = options[i],
    value = options[i + 1];
  if (
    !['--compare-to', '--columns', '--encoding', '--evidence-dir', '--previous-snapshot'].includes(
      key
    ) ||
    !value?.trim() ||
    value.startsWith('--') ||
    flags.has(key)
  ) {
    valid = false;
    break;
  }
  if (key === '--evidence-dir') evidenceDirs.push(value);
  else flags.set(key, value);
}
if (
  !dir ||
  !version ||
  !['md', 'json', 'snapshot'].includes(format) ||
  !valid ||
  (format === 'snapshot' && flags.has('--previous-snapshot'))
) {
  console.error(
    '用法: node cli.js <CSV目录> <目标版本> [md|json|snapshot] [--compare-to 基线版本] [--columns 列配置.json] [--encoding auto|gb18030|utf-16le|utf-16be] [--evidence-dir 解压后的证据目录，可重复] [--previous-snapshot 上轮快照.json]'
  );
  process.exitCode = 2;
} else
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
async function main() {
  const sources = Object.fromEntries(
    ['requirements', 'cases', 'runs'].map((key) => {
      const file = path.join(dir, key + '.csv');
      try {
        return [key, columns.decode(fs.readFileSync(file), flags.get('--encoding') || 'auto').text];
      } catch (error) {
        throw Error(key + '.csv · ' + error.message);
      }
    })
  );
  const profile = flags.has('--columns')
    ? JSON.parse(fs.readFileSync(flags.get('--columns'), 'utf8').replace(/^\uFEFF/, ''))
    : null;
  const data = profile ? columns.apply(sources, profile) : sources;
  let report = audit(data, version, flags.get('--compare-to') || '');
  if (evidenceDirs.length) {
    const readers = await Promise.all(evidenceDirs.map(async (dir) => {
      const root = await fs.promises.realpath(dir);
      return async (name) => {
        const resolved = await fs.promises.realpath(path.join(root, name));
        const rel = path.relative(root, resolved);
        if (rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel))
          throw Error('文件位于证据目录之外');
        return fs.promises.readFile(resolved);
      };
    }));
    report = await require('./evidence').verify(report, readers);
  }
  let current;
  if (format === 'snapshot' || flags.has('--previous-snapshot'))
    current = history.snapshot(data, report);
  if (flags.has('--previous-snapshot')) {
    const raw = columns.decode(fs.readFileSync(flags.get('--previous-snapshot')), 'auto').text;
    report.scopeChanges = history.compare(JSON.parse(raw), current);
  }
  process.stdout.write(
    format === 'md'
      ? markdown(report)
      : JSON.stringify(format === 'snapshot' ? current : report, null, 2) + '\n'
  );
  process.exitCode = report.issues.length ? 1 : 0;
}
