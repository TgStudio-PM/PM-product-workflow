/* Each round carries its own requirement and case definitions. */
(function () {
  'use strict';
  const audit =
    typeof module !== 'undefined' && module.exports
      ? require('./audit')
      : globalThis.AcceptanceAudit;
  const screenshotCheckLabels = new Map([
    ['sha256', '已核对画面 SHA-256'],
    ['png', '仅核对 PNG 文件标识'],
    ['record', '仅核对执行记录'],
  ]);
  function snapshot(tables, report) {
    const trace = new Map(report.trace.filter((t) => t.caseLine).map((t) => [t.caseLine, t]));
    const requirements = audit.readTable('requirements', tables.requirements).map((r) => ({
      id: r.requirement_id,
      title: r.title,
      status: r.source_status || '',
      ...(r.review_disposition ? { reviewDisposition: r.review_disposition } : {}),
      ...(r.review_change ? { reviewChange: r.review_change } : {}),
      sourceVersion: r.version ?? null,
      sourceLine: r.source_line || '',
      line: r.line,
    }));
    const cases = audit.readTable('cases', tables.cases).map((c) => {
      const t = trace.get(c.line);
      return {
        id: c.case_id,
        requirement: c.requirement_id,
        title: c.scenario,
        revision: c.case_revision || '',
        line: c.line,
        state: t.state,
        evidenced: t.tableEvidenced === undefined
          ? undefined
          : t.tableEvidenced && !['failed', 'pending'].includes(t.attachment?.state),
        runLines: t.runLines,
        evidence: t.evidence,
        ...(t.duplicateRuns ? { duplicateRuns: t.duplicateRuns } : {}),
        batch: t.runId || '',
        resultRevision: t.caseRevision || '',
        attachment: t.attachment?.state || '',
        screenshotCheck: t.attachment?.screenshotCheck,
      };
    });
    return {
      kind: 'pm-acceptance-snapshot',
      schema: 1,
      version: report.version,
      sources: report.sources,
      requirements,
      cases,
    };
  }
  function validate(s) {
    if (
      s?.kind !== 'pm-acceptance-snapshot' ||
      s.schema !== 1 ||
      typeof s.version !== 'string' ||
      !s.version.trim()
    )
      throw Error('请选择由验收工具导出的版本快照 JSON');
    if (s.sources !== undefined && (
      !s.sources || Object.keys(audit.headers).some(
        (kind) => typeof s.sources[kind] !== 'string' || !s.sources[kind].trim()
      )
    )) throw Error('快照源表格式无效');
    for (const key of ['requirements', 'cases']) {
      const rows = s[key],
        lines = new Set();
      if (!Array.isArray(rows)) throw Error('版本快照缺少 ' + key);
      for (const row of rows) {
        const fields =
          key === 'requirements'
            ? ['id', 'title', 'status', 'sourceLine']
            : [
                'id',
                'requirement',
                'title',
                'revision',
                'state',
                'evidence',
                'batch',
                'resultRevision',
                'attachment',
              ];
        if (
          !row ||
          fields.some((k) => typeof row[k] !== 'string') ||
          !Number.isSafeInteger(row.line) ||
          row.line < 1 ||
          lines.has(row.line)
        )
          throw Error('快照 ' + key + ' 行格式无效或源行重复');
        lines.add(row.line);
        if (
          key === 'requirements' &&
          row.sourceVersion !== null &&
          typeof row.sourceVersion !== 'string'
        )
          throw Error('快照需求来源版本无效');
        if (
          key === 'requirements' &&
          row.reviewDisposition !== undefined &&
          typeof row.reviewDisposition !== 'string'
        )
          throw Error('快照需求评审处置无效');
        if (
          key === 'requirements' &&
          row.reviewChange !== undefined &&
          typeof row.reviewChange !== 'string'
        )
          throw Error('快照需求评审变更无效');
        if (
          key === 'cases' &&
          (!Array.isArray(row.runLines) ||
            row.runLines.some((n) => !Number.isSafeInteger(n) || n < 1))
        )
          throw Error('快照执行记录行号无效');
        if (
          key === 'cases' && row.duplicateRuns !== undefined && (
            !Array.isArray(row.duplicateRuns) ||
            row.runLines.length < 2 ||
            row.duplicateRuns.length !== row.runLines.length ||
            row.duplicateRuns.some((run, index) =>
              !run || run.line !== row.runLines[index] ||
              ['result', 'evidence', 'runId', 'revision'].some((field) => typeof run[field] !== 'string')
            )
          )
        ) throw Error('快照重复执行明细无效');
        if (key === 'cases' && row.evidenced !== undefined && typeof row.evidenced !== 'boolean')
          throw Error('快照用例的依据状态无效');
        if (
          key === 'cases' &&
          row.screenshotCheck !== undefined &&
          (row.attachment !== 'matched' || !screenshotCheckLabels.has(row.screenshotCheck))
        )
          throw Error('快照用例的画面核验范围无效');
      }
    }
    return s;
  }
  function group(rows, key) {
    const index = new Map();
    for (const row of rows) {
      const k = row[key];
      if (!index.has(k)) index.set(k, []);
      index.get(k).push(row);
    }
    return index;
  }
  function compare(before, after) {
    validate(before);
    validate(after);
    const entries = [];
    for (const type of ['requirements', 'cases']) {
      const a = group(before[type], 'id'),
        b = group(after[type], 'id');
      const beforeCases = type === 'requirements' ? group(before.cases, 'requirement') : null;
      const afterCases = type === 'requirements' ? group(after.cases, 'requirement') : null;
      for (const id of new Set([...a.keys(), ...b.keys()])) {
        const old = a.get(id) || [],
          now = b.get(id) || [];
        const changes = [];
        if (!id || old.length > 1 || now.length > 1) changes.push('编号待核对');
        else if (!old.length) changes.push('本轮新增');
        else if (!now.length) changes.push('本轮不在清单');
        else {
          const x = old[0],
            y = now[0];
          if (x.title !== y.title)
            changes.push(type === 'requirements' ? '需求标题变化' : '场景说明变化');
          if (type === 'requirements') {
            if (x.status !== y.status) changes.push('需求状态变化');
            if ((x.reviewDisposition || '') !== (y.reviewDisposition || ''))
              changes.push('本轮评审处置变化');
            if (
              ['新增', '修改'].includes(y.reviewChange) &&
              (before.version !== after.version || x.reviewChange !== y.reviewChange)
            )
              changes.push('本轮评审记录' + y.reviewChange);
            const mismatch = (r, version) =>
              r.sourceVersion !== null && r.sourceVersion !== version;
            if (
              mismatch(x, before.version) !== mismatch(y, after.version) ||
              (mismatch(y, after.version) && x.sourceVersion !== y.sourceVersion)
            )
              changes.push('来源版本适用情况变化');
            const links = (map) => (map.get(id) || []).map((c) => c.id).sort();
            if (JSON.stringify(links(beforeCases)) !== JSON.stringify(links(afterCases)))
              changes.push('关联用例变化');
          } else {
            if (x.requirement !== y.requirement) changes.push('所属需求变化');
            if (x.revision !== y.revision) changes.push('路径版本变化');
            if (x.state !== y.state) changes.push('执行状态变化');
            if (x.state === '通过' && y.state === '通过' && x.evidenced !== y.evidenced) {
              if (y.evidenced === false) changes.push('本轮通过依据待核对');
              else if (x.evidenced === false && y.evidenced === true && y.attachment !== 'unchecked')
                changes.push('本轮通过依据符合诊断条件');
            }
            if (
              y.state === '通过' && y.attachment === 'unchecked' &&
              (x.attachment !== y.attachment || x.evidenced !== y.evidenced)
            ) changes.push('本轮待核对证据包');
            if (x.screenshotCheck && y.screenshotCheck && x.screenshotCheck !== y.screenshotCheck)
              changes.push('画面核验范围变化');
            if (
              x.resultRevision !== y.resultRevision ||
              x.evidence !== y.evidence ||
              x.batch !== y.batch ||
              x.attachment !== y.attachment
            )
              changes.push('执行依据变化');
            if (x.duplicateRuns && y.duplicateRuns) {
              const records = (rows) => rows.map(({ result, evidence, runId, revision }) =>
                JSON.stringify([result, evidence, runId, revision])
              ).sort();
              if (JSON.stringify(records(x.duplicateRuns)) !== JSON.stringify(records(y.duplicateRuns)))
                changes.push('重复执行明细变化');
            }
          }
        }
        let carryForward = '';
        if (!changes.length) {
          const current = now[0];
          if (type === 'requirements') {
            carryForward = [
              current.sourceVersion !== null && current.sourceVersion !== after.version && '需求版本不匹配',
              audit.sourceNeedsConfirmation(current.status) && '需求状态待核对',
              audit.reviewNeedsFollowup(current.reviewDisposition) && '本轮评审待处理',
            ].filter(Boolean).join('、');
          } else if (current.state !== '通过') carryForward = '本轮待续验';
          else if (current.evidenced !== true) carryForward = '本轮通过依据待核对';
          else if (current.attachment === 'unchecked') carryForward = '本轮待核对证据包';
        }
        entries.push({ type, id, changes, carryForward, before: old, after: now });
      }
    }
    return {
      beforeVersion: before.version,
      afterVersion: after.version,
      beforeSources: before.sources,
      afterSources: after.sources,
      changed: entries.filter((e) => e.changes.length).length,
      carriedForward: entries.filter((e) => e.carryForward).length,
      entries,
    };
  }
  const evidenceLabels = new Map([
    [undefined, '快照未记录依据状态'],
    [true, '已计入有依据的通过'],
    [false, '通过依据待核对'],
  ]);

  function caseEvidenceLabel(row) {
    if (row.state !== '通过') return '';
    if (row.evidenced === true && row.attachment === 'unchecked') return '仅按执行表计入通过';
    return evidenceLabels.get(row.evidenced);
  }

  function side(rows, type) {
    return (
      rows
        .map((r) =>
          type === 'requirements'
            ? [
                r.title,
                r.status,
                r.reviewDisposition ? '本轮评审 ' + r.reviewDisposition : '',
                r.reviewChange ? '评审变更 ' + r.reviewChange : '',
                '需求表行 ' + r.line,
                r.sourceVersion !== null ? '来源版本 ' + (r.sourceVersion || '（空）') : '',
                r.sourceLine ? '条款原文行 ' + r.sourceLine : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : [
                '需求 ' + (r.requirement || '—'),
                r.title,
                '用例表行 ' + r.line,
                r.state,
                caseEvidenceLabel(r),
                r.runLines.length ? '执行表行 ' + r.runLines.join('、') : '',
                r.batch ? '批次 ' + r.batch : '',
                r.evidence,
                r.duplicateRuns
                  ? audit.duplicateRunNotes(r.duplicateRuns)
                  : r.runLines.length > 1 ? '快照未记录重复执行明细' : '',
                r.revision ? '用例路径 ' + r.revision : '',
                r.resultRevision && r.resultRevision !== r.revision
                  ? '执行路径 ' + r.resultRevision
                  : '',
                r.attachment
                  ? '附件 ' +
                    ({
                      matched: '匹配',
                      failed: '待复核',
                      pending: '其他批次待核对',
                      other: '其他形式',
                      unchecked: '未核对证据包',
                    }[r.attachment] || r.attachment)
                  : '',
                r.attachment === 'matched'
                  ? screenshotCheckLabels.get(r.screenshotCheck) || '快照未记录画面核验范围'
                  : '',
              ]
                .filter(Boolean)
                .join(' · ')
        )
        .join(' ／ ') || '—'
    );
  }
  function markdown(result) {
    const cell = (v) =>
      String(v)
        .replace(/[\r\n]+/g, ' ')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replace(/([\\`*_{}\[\]()|])/g, '\\$1');
    const lines = [
      '## 两轮验收清单对照',
      '',
      cell(result.beforeVersion) +
        ' → ' +
        cell(result.afterVersion) +
        '，有变化或待核对的编号 ' +
        result.changed +
        ' 个，另有 ' +
        result.carriedForward +
        ' 个状态未变但仍需处理的需求或用例。',
      '',
      '上轮源表　' + cell(audit.sourceNote(result.beforeSources)),
      '',
      '本轮源表　' + cell(audit.sourceNote(result.afterSources)),
      '',
      '| 对象 | 编号 | 变化或续验事项 | 上轮 | 本轮 |',
      '| --- | --- | --- | --- | --- |',
    ];
    for (const e of result.entries.filter((e) => e.changes.length || e.carryForward))
      lines.push(
        '| ' +
          [
            e.type === 'cases' ? '用例' : '需求',
            e.id || '（空）',
            e.changes.join('、') || e.carryForward,
            side(e.before, e.type),
            side(e.after, e.type),
          ]
            .map(cell)
            .join(' | ') +
          ' |'
      );
    return lines.join('\n') + '\n';
  }
  const api = { snapshot, validate, compare, side, markdown };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ScopeHistory = api;
})();
