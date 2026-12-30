/* Shared by the offline page and the Node CLI. */
(function () {
  'use strict';
  const headers = {
    requirements: ['requirement_id', 'title'],
    cases: ['case_id', 'requirement_id', 'scenario'],
    runs: ['case_id', 'version', 'result', 'evidence'],
  };
  const columnNames = {
    需求编号: 'requirement_id',
    需求标题: 'title',
    用例编号: 'case_id',
    验收场景: 'scenario',
    交付版本: 'version',
    执行结果: 'result',
    执行依据: 'evidence',
    需求状态: 'source_status',
    评审处置: 'review_disposition',
    评审变更: 'review_change',
    条款原文行: 'source_line',
    路径版本: 'case_revision',
    执行批次: 'run_id',
  };
  const resultNames = new Map([
    ['通过', 'passed'],
    ['失败', 'failed'],
    ['阻塞', 'blocked'],
    ['待执行', 'pending'],
  ]);
  const resultLabels = new Map([...resultNames].map(([label, value]) => [value, label]));

  function duplicateRunDetails(rows) {
    if (rows.length < 2) return {};
    return {
      duplicateRuns: rows.map((row) => ({
        line: row.line,
        result: row.result,
        evidence: row.evidence,
        runId: row.run_id || '',
        revision: row.case_revision || '',
      })),
    };
  }

  function duplicateRunNotes(rows = []) {
    return rows.map((row) => [
      '执行表行 ' + row.line,
      resultLabels.get(row.result) || (row.result ? '无效结果 ' + row.result : '结果缺失'),
      row.runId ? '批次 ' + row.runId : '',
      row.revision ? '执行路径 ' + row.revision : '',
      row.evidence || '依据未填',
    ].filter(Boolean).join(' · ')).join(' ／ ');
  }

  function canonicalName(cell) {
    const name = cell.trim();
    return Object.hasOwn(columnNames, name) ? columnNames[name] : name;
  }

  function readCSV(source) {
    const input = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const rows = [];
    let cells = [],
      cell = '',
      state = 'plain',
      line = 1,
      start = 1;
    function endRow() {
      cells.push(cell);
      if (cells.some((value) => value.trim())) rows.push({ line: start, cells });
      cells = [];
      cell = '';
      state = 'plain';
      start = line + 1;
    }
    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      if (state === 'quoted') {
        if (ch === '"') {
          if (input[i + 1] === '"') {
            cell += '"';
            i++;
          } else state = 'closed';
        } else {
          cell += ch;
          if (ch === '\n') line++;
        }
      } else if (ch === ',') {
        cells.push(cell);
        cell = '';
        state = 'plain';
      } else if (ch === '\n') {
        endRow();
        line++;
      } else if (ch === '"' && cell === '' && state === 'plain') {
        state = 'quoted';
      } else {
        if (state === 'closed' || ch === '"') throw Error('第 ' + line + ' 行的引号格式有误');
        cell += ch;
      }
    }
    if (state === 'quoted') throw Error('第 ' + start + ' 行有未闭合的引号');
    endRow();
    return rows;
  }

  function readTable(kind, source) {
    const [head, ...rows] = typeof source === 'string' ? readCSV(source) : source.rows;
    const names = head?.cells.map(canonicalName) || [];
    const missing = headers[kind].filter((name) => !names.includes(name));
    if (missing.length) throw Error('缺少列 ' + missing.join(', '));
    const named = names.filter(Boolean);
    if (new Set(named).size !== named.length) throw Error('列名重复');
    return rows.map(({ line, cells }) => {
      if (cells.length !== names.length) throw Error('第 ' + line + ' 行的列数与表头不一致');
      const record = Object.fromEntries(
        headers[kind].map((name) => [name, cells[names.indexOf(name)].trim()])
      );
      const optionalNames = {
        requirements: ['version', 'source_status', 'source_line', 'review_disposition', 'review_change'],
        cases: ['case_revision'],
        runs: ['case_revision', 'run_id'],
      };
      for (const optional of optionalNames[kind]) {
        const index = names.indexOf(optional);
        if (index >= 0) record[optional] = cells[index].trim();
      }
      if (kind === 'runs') record.result = resultNames.get(record.result) || record.result;
      return { ...record, line };
    });
  }

  function group(rows, key) {
    const map = new Map();
    for (const row of rows) {
      const id = row[key];
      if (!id) continue;
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(row);
    }
    return map;
  }

  const confirmed = new Set(['confirmed', '已确认', 'confirmed（已确认）', 'confirmed(已确认)']);
  const resolvedReview = new Set(['已处理', '接受变更']);
  const sourceNeedsConfirmation = (status) => Boolean(status) && !confirmed.has(status.toLowerCase());
  const reviewNeedsFollowup = (disposition) => Boolean(disposition) && !resolvedReview.has(disposition);

  function audit(sources, target, compareTo = '') {
    const version = target.trim();
    if (!version) throw Error('请填写本轮验收版本');
    const baseline = compareTo.trim();
    if (baseline === version) throw Error('基线与本轮版本相同，请选择另一个版本');
    const tables = {};
    const issues = [];
    const sourceNames = {};
    for (const kind of Object.keys(headers)) {
      sourceNames[kind] = sources[kind]?.name || kind + '.csv';
      try {
        tables[kind] = readTable(kind, sources[kind]);
      } catch (error) {
        throw Error(sourceNames[kind] + ' · ' + error.message);
      }
    }
    function flag(rule, file, row, id, action) {
      issues.push({
        rule,
        file: sourceNames[file],
        line: row?.line || null,
        id: id || '—',
        action,
      });
    }
    const req = group(tables.requirements, 'requirement_id');
    const cases = group(tables.cases, 'case_id');
    const selected = tables.runs.filter((row) => row.version === version);
    const runs = group(selected, 'case_id');
    const byReq = group(tables.cases, 'requirement_id');
    const usableBaseline = (row) =>
      Boolean(row.title) &&
      (row.version === undefined || row.version === version) &&
      !sourceNeedsConfirmation(row.source_status) &&
      !reviewNeedsFollowup(row.review_disposition);
    let covered = 0,
      evidenced = 0;
    const evidencedLines = new Set();
    for (const [kind, key, index] of [
      ['requirements', 'requirement_id', req],
      ['cases', 'case_id', cases],
    ]) {
      if (!tables[kind].length) flag('空表', kind, null, '', '补充本轮要检查的数据。');
      for (const row of tables[kind]) {
        if (!row[key]) flag('编号缺失', kind, row, '', '补充稳定编号后再建立关联。');
        else if (index.get(row[key]).length > 1)
          flag('编号重复', kind, row, row[key], '核对同号行并消除歧义。');
        if (!(row.title ?? row.scenario))
          flag('说明缺失', kind, row, row[key], '补充需求标题或可复验的场景。');
      }
    }
    for (const row of tables.requirements) {
      if (row.version !== undefined && row.version !== version)
        flag(
          '需求版本不匹配',
          'requirements',
          row,
          row.requirement_id,
          '需求表版本为「' + (row.version || '空') + '」，请核对本轮版本 ' + version + '。'
        );
      if (sourceNeedsConfirmation(row.source_status))
        flag(
          '需求状态待核对',
          'requirements',
          row,
          row.requirement_id,
          '来源状态为「' + row.source_status + '」，请负责人确认本轮验收范围。'
        );
      if (reviewNeedsFollowup(row.review_disposition))
        flag(
          '本轮评审待处理',
          'requirements',
          row,
          row.requirement_id,
          '本轮评审处置为「' + row.review_disposition + '」，请核对对应条款后再签收。'
        );
      if (req.get(row.requirement_id)?.length !== 1 || !row.title) continue;
      const linked = (byReq.get(row.requirement_id) || []).filter(
        (c) => cases.get(c.case_id)?.length === 1 && c.scenario
      );
      if (linked.length) covered++;
      else
        flag(
          '缺验收用例',
          'requirements',
          row,
          row.requirement_id,
          '关联至少一条编号唯一、含场景的用例。'
        );
    }
    for (const row of tables.cases) {
      if (req.get(row.requirement_id)?.length !== 1)
        flag('需求引用无效', 'cases', row, row.case_id, '核对需求编号及其唯一性。');
      if (cases.get(row.case_id)?.length === 1 && !runs.has(row.case_id))
        flag('本版未执行', 'cases', row, row.case_id, '为本轮版本补录一次执行结论。');
    }
    for (const row of tables.runs) {
      if (!row.version) flag('执行版本缺失', 'runs', row, row.case_id, '核对执行对应的交付版本。');
    }
    for (const row of selected) {
      const linked = cases.get(row.case_id);
      const uniqueRun = runs.get(row.case_id)?.length === 1;
      if (linked?.length !== 1)
        flag('用例引用无效', 'runs', row, row.case_id, '核对用例编号及其唯一性。');
      if (runs.get(row.case_id)?.length > 1)
        flag('本版结论重复', 'runs', row, row.case_id, '保留本版最终结论，历史执行另行归档。');
      if (!['passed', 'failed', 'blocked', 'pending'].includes(row.result))
        flag('结果值无效', 'runs', row, row.case_id, '填写 passed、failed、blocked 或 pending。');
      else if (row.result !== 'passed')
        flag(
          '尚未通过',
          'runs',
          row,
          row.case_id,
          '当前结果为 ' + row.result + '，核对处置或复验计划。'
        );
      if (['passed', 'failed', 'blocked'].includes(row.result) && !row.evidence)
        flag('缺执行依据', 'runs', row, row.case_id, '补充复现说明、证据路径或记录编号。');
      const pathMatches =
        linked?.length !== 1 ||
        !linked[0].case_revision ||
        linked[0].case_revision === row.case_revision;
      if (!pathMatches)
        flag(
          '执行路径版本不符',
          'runs',
          row,
          row.case_id,
          '执行记录的路径版本与当前用例不同或缺失，请按当前路径复验。'
        );
      if (
        uniqueRun &&
        linked?.length === 1 &&
        linked[0].scenario &&
        req.get(linked[0].requirement_id)?.length === 1 &&
        usableBaseline(req.get(linked[0].requirement_id)[0]) &&
        pathMatches &&
        row.result === 'passed' &&
        row.evidence
      ) {
        evidenced++;
        evidencedLines.add(row.line);
      }
    }
    const allRuns = group(tables.runs, 'case_id');
    const trace = tables.cases.map((c) => {
      const reqRows = req.get(c.requirement_id) || [];
      const uniqueCase = cases.get(c.case_id)?.length === 1;
      const current = uniqueCase ? runs.get(c.case_id) || [] : [];
      const run = current.length === 1 ? current[0] : null;
      let state = '未执行';
      if (!uniqueCase) state = '用例编号无效';
      else if (current.length > 1) state = '执行结论重复';
      else if (run) state = resultLabels.get(run.result) || '结果无效';
      return {
        requirementId: c.requirement_id,
        requirementTitle: reqRows.length === 1 ? reqRows[0].title : '',
        requirementLine: reqRows.length === 1 ? reqRows[0].line : null,
        caseId: c.case_id,
        caseLine: c.line,
        scenario: c.scenario,
        state,
        runLines: current.map((r) => r.line),
        evidence: run?.evidence || '',
        ...duplicateRunDetails(current),
        otherVersions: uniqueCase
          ? [
              ...new Set(
                (allRuns.get(c.case_id) || [])
                  .map((r) => r.version)
                  .filter((v) => v && v !== version)
              ),
            ]
          : [],
      };
    });
    for (const r of tables.requirements) {
      if (req.get(r.requirement_id)?.length === 1 && byReq.has(r.requirement_id)) continue;
      trace.push({
        requirementId: r.requirement_id,
        requirementTitle: r.title,
        requirementLine: r.line,
        caseId: '',
        caseLine: null,
        scenario: '',
        state: req.get(r.requirement_id)?.length === 1 ? '缺验收用例' : '需求编号无效',
        runLines: [],
        evidence: '',
        otherVersions: [],
      });
    }
    const reqLine = new Map(tables.requirements.map((r) => [r.line, r]));
    for (const item of trace) {
      const r = reqLine.get(item.requirementLine);
      if (r?.source_status) item.sourceStatus = r.source_status;
      if (r?.review_disposition) item.reviewDisposition = r.review_disposition;
      if (r?.review_change) item.reviewChange = r.review_change;
      if (r?.version !== undefined) item.requirementVersion = r.version;
      if (r?.source_line) item.sourceLine = r.source_line;
      if (item.runLines.length === 1) {
        const run = runs.get(item.caseId)[0];
        if (run.result === 'passed') item.tableEvidenced = evidencedLines.has(run.line);
        if (/^report\.json · T\d+-C\d+(?: · |$)/.test(run.evidence)) {
          item.rawResult = run.result;
          item.attachment = { state: 'unchecked', detail: '仅核对执行表，未核对证据包' };
        }
        if (run.run_id) item.runId = run.run_id;
        if (run.case_revision) item.caseRevision = run.case_revision;
      }
    }
    const comparison = baseline
      ? compareRuns(tables.cases, tables.runs, cases, runs, baseline, evidencedLines)
      : null;
    return {
      version,
      sources: sourceNames,
      requirements: tables.requirements.length,
      cases: tables.cases.length,
      selectedRuns: selected.length,
      otherVersionRuns: tables.runs.filter((r) => r.version && r.version !== version).length,
      covered,
      evidenced,
      issues,
      trace,
      comparison,
    };
  }

  function compareRuns(caseRows, allRuns, cases, current, baseline, evidencedLines) {
    const old = group(
      allRuns.filter((r) => r.version === baseline),
      'case_id'
    );
    const entries = [];
    for (const c of caseRows) {
      if (cases.get(c.case_id)?.length !== 1) continue;
      const previous = old.get(c.case_id) || [],
        next = current.get(c.case_id) || [];
      const a = previous.length === 1 ? previous[0] : null,
        b = next.length === 1 ? next[0] : null;
      const comparable =
        a?.case_revision && b?.case_revision && a.case_revision === b.case_revision;
      let observation;
      if (previous.length > 1 || next.length > 1) observation = '结论重复，待核对';
      else if (!b) observation = a ? '本版待复验' : '两版均无执行';
      else if (
        (a?.case_revision && b.case_revision && a.case_revision !== b.case_revision) ||
        (c.case_revision && c.case_revision !== b.case_revision)
      )
        observation = '路径版本不同或缺失';
      else if (!resultLabels.has(b.result) || (a && !resultLabels.has(a.result)))
        observation = '结果值待核对';
      else if (b.result === 'passed' && !b.evidence) observation = '本版通过待补证';
      else if (b.result === 'passed' && !evidencedLines.has(b.line))
        observation = '本版通过依据待核对';
      else if (b.result === 'blocked' || b.result === 'pending') observation = '本版待继续执行';
      else if (b.result === 'failed' && !a) observation = '本版失败待核对';
      else if (b.result === 'failed')
        observation = a.result === 'passed' ? '本版出现失败' : '本版仍需核对失败';
      else if (!a) observation = '仅本版有记录';
      else observation = a.result === 'passed' ? '两版记录均通过' : '本版复验通过';
      const view = (rows, single) => ({
        result: single?.result || (rows.length ? '多条' : '无记录'),
        lines: rows.map((r) => r.line),
        evidence: single?.evidence || '',
        runId: single?.run_id || '',
        revision: single?.case_revision || '',
        ...duplicateRunDetails(rows),
      });
      entries.push({
        caseId: c.case_id,
        scenario: c.scenario,
        observation,
        match: comparable ? '相同路径版本' : '按用例编号',
        caseRevision: c.case_revision || '',
        before: view(previous, a),
        after: view(next, b),
      });
    }
    return {
      baseline,
      baselineRuns: allRuns.filter((r) => r.version === baseline).length,
      entries,
    };
  }

  function sourceNote(sources) {
    if (!sources) return '快照未记录源表';
    return [
      '需求表 ' + sources.requirements,
      '用例表 ' + sources.cases,
      '执行表 ' + sources.runs,
    ].join(' · ');
  }

  function uncheckedEvidenceNote(report) {
    const count = report.trace.filter((row) => row.tableEvidenced && row.attachment?.state === 'unchecked').length;
    return count ? '其中 ' + count + ' 条仅核对执行表，证据包待核对。' : '';
  }

  function markdown(report) {
    const cell = (value) =>
      String(value ?? '—')
        .replace(/[\r\n]+/g, ' ')
        .replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
        .replace(/([\\`*_{}\[\]()|])/g, '\\$1');
    const uncheckedNote = uncheckedEvidenceNote(report);
    const out = [
      '# 验收数据诊断',
      '',
      '目标版本　' + cell(report.version),
      '',
      '需求覆盖 ' +
        report.covered +
        '/' +
        report.requirements +
        '，有依据的通过用例 ' +
        report.evidenced +
        '/' +
        report.cases +
        '。其他版本执行记录 ' +
        report.otherVersionRuns +
        ' 条。',
      '',
      ...(uncheckedNote ? [uncheckedNote, ''] : []),
      '发现 ' +
        report.issues.length +
        ' 项。' +
        (report.attachments
          ? '证据包核对 ' +
            report.attachments.matched +
            ' 条，异常 ' +
            report.attachments.failed +
            ' 条，其他批次待核对 ' +
            (report.attachments.pending ?? 0) +
            ' 条，其他形式依据 ' +
            report.attachments.other +
            ' 条。'
          : '依据栏仅检查是否填写，实际内容需由验收人核对。'),
      '',
      '| 问题 | 文件 | 起始行 | 对象 | 下一步 |',
      '| --- | --- | --- | --- | --- |',
      ...report.issues.map(
        (i) => '| ' + [i.rule, i.file, i.line, i.id, i.action].map(cell).join(' | ') + ' |'
      ),
      '',
      '## 逐条核对',
      '',
      cell(sourceNote(report.sources)),
      '',
      '| 需求 | 用例与场景 | 本版执行 | 依据 | 源表起始行（需求 / 用例 / 执行） |',
      '| --- | --- | --- | --- | --- |',
      ...report.trace.map(
        (t) =>
          '| ' +
          [
            [
              t.requirementId,
              t.requirementTitle,
              t.sourceStatus,
              t.reviewDisposition ? '本轮评审 ' + t.reviewDisposition : '',
              t.reviewChange ? '评审变更 ' + t.reviewChange : '',
              t.requirementVersion,
              t.sourceLine ? '原文行 ' + t.sourceLine : '',
            ]
              .filter(Boolean)
              .join(' · ') || '—',
            [t.caseId, t.scenario].filter(Boolean).join(' · ') || '—',
            t.state,
            [
              duplicateRunNotes(t.duplicateRuns) || t.evidence || '—',
              t.runId ? '批次 ' + t.runId : '',
              t.attachment?.detail,
            ]
              .filter(Boolean)
              .join(' · '),
            [t.requirementLine || '—', t.caseLine || '—', t.runLines.join(', ') || '—'].join(' / '),
          ]
            .map(cell)
            .join(' | ') +
          ' |'
      ),
      '',
    ];
    if (report.comparison) {
      const cmp = report.comparison;
      out.push(
        '## 两版执行对照',
        '',
        '基线 ' +
          cell(cmp.baseline) +
          '，目标 ' +
          cell(report.version) +
          '，基线执行 ' +
          cmp.baselineRuns +
          ' 条。',
        '',
        '| 用例 | 基线记录 | 本版记录 | 观察 | 匹配依据与当前用例路径 |',
        '| --- | --- | --- | --- | --- |'
      );
      const record = (v) =>
        [
          v.result,
          v.lines.length ? '行 ' + v.lines.join(',') : '',
          v.evidence,
          v.runId ? '批次 ' + v.runId : '',
          v.revision ? '执行路径 ' + v.revision : '',
          duplicateRunNotes(v.duplicateRuns),
        ]
          .filter(Boolean)
          .join(' · ');
      for (const c of cmp.entries)
        out.push(
          '| ' +
            [
              c.caseId,
              record(c.before),
              record(c.after),
              [c.observation, c.recordedObservation].filter(Boolean).join(' · '),
              c.caseRevision ? c.match + ' · 当前用例路径 ' + c.caseRevision : c.match,
            ]
              .map(cell)
              .join(' | ') +
            ' |'
        );
      out.push('');
    }
    if (report.scopeChanges) {
      const history =
        typeof module !== 'undefined' && module.exports
          ? require('./scope-history')
          : globalThis.ScopeHistory;
      out.push(history.markdown(report.scopeChanges));
    }
    return out.join('\n');
  }
  const api = {
    audit, markdown, sourceNote, uncheckedEvidenceNote, duplicateRunNotes, readCSV, readTable,
    canonicalName, headers, sourceNeedsConfirmation, reviewNeedsFollowup,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.AcceptanceAudit = api;
})();
