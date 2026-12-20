/* Column choices refer to exact header positions. Profiles contain names and indices, no data rows. */
(function () {
  'use strict';
  const core =
    typeof module !== 'undefined' && module.exports
      ? require('./audit')
      : globalThis.AcceptanceAudit;
  const extra = {
    requirements: ['version', 'source_status', 'source_line', 'review_disposition', 'review_change'],
    cases: ['case_revision'],
    runs: ['case_revision', 'run_id'],
  };
  const labels = {
    requirement_id: '需求编号',
    title: '需求标题',
    case_id: '用例编号',
    scenario: '验收场景',
    version: '交付版本',
    result: '执行结果',
    evidence: '执行依据',
    source_status: '需求状态',
    review_disposition: '评审处置',
    review_change: '评审变更',
    source_line: '条款原文行',
    case_revision: '路径版本',
    run_id: '执行批次',
  };
  const kinds = Object.keys(core.headers);
  function fields(kind) {
    return [...core.headers[kind], ...extra[kind]];
  }
  function raw(sources) {
    return Object.fromEntries(
      kinds.map((k) => {
        const input = sources[k],
          source =
            typeof input === 'string' ? { name: k + '.csv', rows: core.readCSV(input) } : input;
        if (!source?.rows?.length) throw Error((source?.name || k) + ' 没有表头');
        return [k, source];
      })
    );
  }
  function suggest(sources) {
    const tables = raw(sources),
      mapping = { schema: 1, tables: {} };
    for (const k of kinds) {
      const header = tables[k].rows[0].cells.slice(),
        cols = header.map(core.canonicalName),
        assign = {};
      for (const field of fields(k)) {
        const index = cols.indexOf(field);
        if (index >= 0 && cols.lastIndexOf(field) === index) assign[field] = index;
      }
      mapping.tables[k] = { header, assign };
    }
    return mapping;
  }
  function validate(profile, complete = true) {
    if (profile?.schema !== 1 || !profile.tables || typeof profile.tables !== 'object')
      throw Error('列配置格式有误');
    for (const kind of kinds) {
      const t = profile.tables[kind];
      if (
        !t ||
        !Array.isArray(t.header) ||
        t.header.some((c) => typeof c !== 'string') ||
        !t.assign ||
        typeof t.assign !== 'object' ||
        Array.isArray(t.assign)
      )
        throw Error(kind + ' 列配置格式有误');
      const used = new Set();
      for (const [field, index] of Object.entries(t.assign)) {
        if (
          !fields(kind).includes(field) ||
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= t.header.length
        )
          throw Error(kind + ' 含无效列位置');
        if (used.has(index)) throw Error(kind + ' 有一列重复对应多个字段');
        used.add(index);
      }
      if (complete)
        for (const key of core.headers[kind])
          if (!Object.hasOwn(t.assign, key))
            throw Error(kind + ' 须指定「' + labels[key] + '」所在列');
    }
    return profile;
  }
  function apply(sources, profile) {
    validate(profile);
    const tables = raw(sources),
      out = {};
    for (const kind of kinds) {
      const src = tables[kind],
        p = profile.tables[kind],
        chosen = fields(kind).filter((k) => Object.hasOwn(p.assign, k));
      if (JSON.stringify(src.rows[0].cells) !== JSON.stringify(p.header))
        throw Error(src.name + ' 的表头或列序已经变化，请重新读取原表列名');
      const rows = [{ line: src.rows[0].line, cells: chosen }];
      for (const row of src.rows.slice(1)) {
        if (row.cells.length !== p.header.length)
          throw Error(src.name + ' 第 ' + row.line + ' 行的列数与表头不一致');
        rows.push({ line: row.line, cells: chosen.map((k) => row.cells[p.assign[k]]) });
      }
      out[kind] = { name: src.name, rows };
    }
    return out;
  }
  function decode(bytes, encoding = 'auto') {
    let label = encoding;
    const b = new Uint8Array(bytes);
    if (label === 'auto') {
      if (b[0] === 0xff && b[1] === 0xfe) label = 'utf-16le';
      else if (b[0] === 0xfe && b[1] === 0xff) label = 'utf-16be';
      else label = 'utf-8';
    }
    if (!['utf-8', 'utf-16le', 'utf-16be', 'gb18030'].includes(label))
      throw Error('不支持该文件编码');
    try {
      const text = new TextDecoder(label, { fatal: true }).decode(b);
      if (text.includes('\u0000')) throw Error('NUL');
      return { text, encoding: label };
    } catch {
      throw Error('无法按 ' + label + ' 读取。请核对 CSV 编码，中文旧格式可选 GB18030。');
    }
  }
  const api = { fields, kinds, labels, raw, suggest, validate, apply, decode };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ColumnMap = api;
})();
