/* Source locations refer to the two imported Markdown snapshots. */
(function () {
  'use strict';
  const defaultRules = [
    {
      area: '角色与操作入口',
      keywords: ['角色', '管理员', '经办人', '权限', '只读', '入口'],
      question: '哪些角色能看见入口，哪些角色可以操作？',
    },
    {
      area: '状态与流转',
      keywords: ['退回', '撤回', '重新提交', '审批', '状态', '作废'],
      question: '正向、退回和重新进入的路径各自到哪里？',
    },
    {
      area: '字段与存量数据',
      keywords: ['必填', '默认值', '草稿', '旧记录', '历史', '字段'],
      question: '已有记录如何显示和保存，必填校验在哪一步触发？',
    },
    {
      area: '交付物与可见范围',
      keywords: ['导出', '附件', '打印', '下载', '归档'],
      question: '交付内容、筛选范围和接收方是否随之变化？',
    },
  ];
  const states = ['待核对', '需修改', '已处理', '接受变更'];
  const commentReason = 'Markdown 注释';
  function cells(line) {
    const text = line.trim();
    if (!text.includes('|')) return null;
    const values = [];
    let value = '';
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '\\' && text[i + 1] && '\\|`*_[]'.includes(text[i + 1])) {
        value += text[++i];
      } else if (ch === '|') {
        values.push(value.trim());
        value = '';
      } else value += ch;
    }
    values.push(value.trim());
    if (text.startsWith('|')) values.shift();
    if (text.endsWith('|') && values.at(-1) === '') values.pop();
    return values;
  }

  // Extract the workflow's 编号 / 规则 tables even when prose surrounds a table.
  function rulesInBody(body, firstLine, parentPath, commentLines) {
    const prose = [],
      rows = [],
      excluded = {};
    let fence = null;
    for (let i = 0; i < body.length; i++) {
      if (commentLines.has(firstLine + i)) {
        excluded[firstLine + i] = commentReason;
        continue;
      }
      const line = body[i],
        marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        prose.push(line);
        excluded[firstLine + i] = '围栏示例';
        if (
          marker &&
          marker[1][0] === fence[0] &&
          marker[1].length >= fence.length &&
          !marker[2].trim()
        )
          fence = null;
        continue;
      }
      if (marker) {
        prose.push(line);
        excluded[firstLine + i] = '围栏示例';
        fence = marker[1];
        continue;
      }
      const names = cells(line);
      if (!names?.includes('编号') || !names.includes('规则')) {
        prose.push(line);
        continue;
      }
      const divider = cells(body[i + 1] || '');
      if (
        !divider ||
        divider.length !== names.length ||
        !divider.every((s) => /^:?-{3,}:?$/.test(s))
      ) {
        prose.push(line);
        continue;
      }
      if (new Set(names).size !== names.length)
        throw Error('第 ' + (firstLine + i) + ' 行的规则表有重复表头');
      const idColumn = names.indexOf('编号'),
        ruleColumn = names.indexOf('规则');
      const header = body[i],
        separator = body[i + 1],
        headerLine = firstLine + i;
      const initialCount = rows.length;
      i++;
      while (i + 1 < body.length) {
        const raw = body[i + 1],
          values = cells(raw);
        if (!values || !raw.trim() || commentLines.has(firstLine + i + 1)) break;
        i++;
        const n = firstLine + i;
        if (values.length !== names.length) throw Error('第 ' + n + ' 行的规则表列数与表头不同');
        const id = values[idColumn];
        if (!/^[A-Za-z0-9][\w.-]*$/.test(id)) throw Error('第 ' + n + ' 行需填写唯一的规则编号');
        const title = id + (values[ruleColumn] ? ' · ' + values[ruleColumn] : '');
        const ordered = names
          .map((name, index) => [name, values[index]])
          .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        rows.push({
          key: 'id:' + id,
          title,
          ruleTitle: values[ruleColumn],
          ruleStatus: values[names.indexOf('状态')] || '',
          path: parentPath.concat(id),
          start: n,
          end: n,
          body: header + '\n' + separator + '\n' + raw,
          comparisonBody: JSON.stringify(ordered),
          lineNumbers: [headerLine, headerLine + 1, n],
        });
      }
      if (rows.length === initialCount) prose.push(header, separator);
      else for (let n = headerLine; n <= firstLine + i; n++) excluded[n] = '按编号单列的规则表';
    }
    while (prose.length && !prose.at(-1).trim()) prose.pop();
    return { prose: prose.join('\n'), rows, excluded };
  }
  function parse(text, { includeComments = false } = {}) {
    if (typeof text !== 'string' || !text.trim()) throw Error('请提供有正文的 Markdown');
    const lines = text
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .split('\n');
    const sections = [],
      keys = new Set(),
      parents = [],
      commentLines = new Set();
    let heading = null,
      body = [],
      start = 1,
      fence = null,
      comment = false;
    function add(section) {
      if (keys.has(section.key))
        throw Error('第 ' + section.start + ' 行与前文条款重名或编号重复，请补充唯一的 [编号]。');
      keys.add(section.key);
      sections.push(section);
    }
    function finish(end) {
      if (!heading && !body.some((s, i) => s.trim() && !commentLines.has(start + i))) return;
      const key = heading?.key || '@preamble',
        title = heading?.title || '文档前言';
      while (body.length && !body.at(-1).trim()) body.pop();
      const path = heading?.path || [];
      const extracted = rulesInBody(body, start + (heading ? 1 : 0), path, commentLines);
      add({
        key,
        title,
        path,
        start,
        end: Math.max(start, end),
        bodyStart: start + (heading ? 1 : 0),
        body: body.join('\n'),
        comparisonBody: extracted.prose,
        ...(Object.keys(extracted.excluded).length ? { bodyExclusions: extracted.excluded } : {}),
      });
      for (const row of extracted.rows) add(row);
    }
    for (const [i, line] of lines.entries()) {
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        body.push(line);
        if (
          marker &&
          marker[1][0] === fence[0] &&
          marker[1].length >= fence.length &&
          !marker[2].trim()
        )
          fence = null;
        continue;
      }
      if (!includeComments && (comment || /^ {0,3}<!--/.test(line))) {
        const close = line.indexOf('-->');
        comment = close < 0;
        if (comment || !line.slice(close + 3).trim()) commentLines.add(i + 1);
        body.push(line);
        continue;
      }
      if (marker) {
        fence = marker[1];
        body.push(line);
        continue;
      }
      const found = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/.exec(line);
      if (!found) {
        body.push(line);
        continue;
      }
      finish(i);
      const level = found[1].length;
      const raw = found[2].replace(/\s+#+\s*$/, '').trim();
      const named = /^\[([A-Za-z0-9][\w.-]*)\](?:\s+(.+))?$/.exec(raw);
      const title = named ? named[2] || named[1] : raw;
      while (parents.length && parents.at(-1).level >= level) parents.pop();
      const path = parents.map((p) => p.title).concat(title);
      const identity = parents.map((p) => p.identity).concat(named ? '#' + named[1] : title);
      heading = { key: named ? 'id:' + named[1] : 'path:' + JSON.stringify(identity), title, path };
      parents.push({ level, title, identity: identity.at(-1) });
      start = i + 1;
      body = [];
    }
    finish(lines.length);
    return sections;
  }
  function checkRules(rules) {
    if (!Array.isArray(rules)) throw Error('规则须为数组');
    const seen = new Set();
    for (const r of rules) {
      if (
        !r ||
        typeof r.area !== 'string' ||
        !r.area.trim() ||
        seen.has(r.area) ||
        typeof r.question !== 'string' ||
        !r.question.trim() ||
        !Array.isArray(r.keywords) ||
        !r.keywords.length ||
        r.keywords.some((k) => typeof k !== 'string' || !k.trim())
      )
        throw Error('每条规则需要唯一的 area、非空的 keywords 和 question');
      seen.add(r.area);
    }
    return rules;
  }
  function compare(before, after, rules = defaultRules, options = {}) {
    checkRules(rules);
    const oldList = parse(before, options),
      newList = parse(after, options);
    const old = new Map(oldList.map((s) => [s.key, s]));
    const current = new Map(newList.map((s) => [s.key, s]));
    const changes = [];
    for (const key of new Set([...current.keys(), ...old.keys()])) {
      const a = old.get(key) || null,
        b = current.get(key) || null;
      if (
        a &&
        b &&
        a.title === b.title &&
        a.comparisonBody === b.comparisonBody &&
        JSON.stringify(a.path) === JSON.stringify(b.path)
      )
        continue;
      const text = [a, b]
        .filter(Boolean)
        .flatMap((section) => [
          section.title,
          ...section.body.split('\n').filter(
            (_, i) => section.bodyExclusions?.[section.bodyStart + i] !== commentReason
          ),
        ])
        .join('\n')
        .toLowerCase();
      const impacts = rules
        .map((r) => ({
          area: r.area,
          question: r.question,
          hits: r.keywords.filter((k) => text.includes(k.toLowerCase())),
        }))
        .filter((r) => r.hits.length);
      changes.push({ key, kind: !a ? '新增' : !b ? '移除' : '修改', before: a, after: b, impacts });
    }
    return changes;
  }
  function validDecision(d) {
    return (
      d &&
      states.includes(d.state) &&
      typeof d.owner === 'string' &&
      typeof d.note === 'string' &&
      (d.state === '待核对' || (d.owner.trim() && d.note.trim()))
    );
  }
  function impactEvidence(change) {
    if (!change.impacts.length) return [];
    const diff =
      typeof module !== 'undefined' && module.exports ? require('./diff') : globalThis.ClauseDiff;
    const observations = [];
    for (const side of ['before', 'after']) {
      const section = change[side];
      if (section && section.key !== '@preamble' && !section.lineNumbers)
        observations.push({
          side,
          line: section.start,
          text: section.title,
          changed: change.before?.title !== change.after?.title,
        });
    }
    for (const row of diff.compareLines(change.before, change.after, { highlight: false })) {
      for (const side of ['before', 'after']) {
        if (row[side] && change[side]?.bodyExclusions?.[row[side].line] !== commentReason)
          observations.push({
            side,
            line: row[side].line,
            text: row[side].spans.map((s) => s.text).join(''),
            changed: row.changed,
          });
      }
    }
    return change.impacts.map((r) => {
      const lines = [];
      for (const obs of observations) {
        const lower = obs.text.toLowerCase(),
          hits = r.hits.filter((k) => lower.includes(k.toLowerCase()));
        if (hits.length) lines.push({ ...obs, hits });
      }
      return { ...r, lines };
    });
  }
  function validateChecks(checks) {
    if (!Array.isArray(checks)) throw Error('核对清单须为数组');
    const ids = new Set();
    for (const c of checks) {
      if (!c || typeof c.id !== 'string' || !c.id.trim() || ids.has(c.id))
        throw Error('核对项编号缺失或重复');
      ids.add(c.id);
      const byId = typeof c.clauseId === 'string' && /^[A-Za-z0-9][\w.-]*$/.test(c.clauseId);
      const byPath =
        Array.isArray(c.headingPath) &&
        c.headingPath.length > 0 &&
        c.headingPath.every((s) => typeof s === 'string' && s.trim());
      if (
        (byId && c.headingPath !== undefined) ||
        (byPath && c.clauseId !== undefined) ||
        (!byId && !byPath)
      )
        throw Error('每条核对项需要一个条款编号或完整标题路径');
      if (
        !['present', 'absent'].includes(c.expect) ||
        typeof c.phrase !== 'string' ||
        !c.phrase.trim() ||
        /[\n\r]/.test(c.phrase)
      )
        throw Error('核对方式须为 present 或 absent，核对片段须为单行非空原文');
      if (typeof c.basis !== 'string' || !c.basis.trim()) throw Error('请填写这条核对的决定依据');
      if (c.searchIn !== undefined && !['requirement', 'all'].includes(c.searchIn))
        throw Error('核对文本范围无效');
    }
    return checks;
  }
  function evaluateChecks(bundle) {
    const checks = validateChecks(bundle.checks ?? []);
    if (!checks.length) return [];
    const before = parse(bundle.before),
      after = parse(bundle.after);
    const matchesTableRow = (row, phrase) =>
      row.includes(phrase) || (cells(row) || []).some((value) => value.includes(phrase));
    function inspect(sections, c) {
      const hits = sections.filter((s) =>
        c.clauseId
          ? s.key === 'id:' + c.clauseId
          : JSON.stringify(s.path) === JSON.stringify(c.headingPath)
      );
      if (hits.length !== 1)
        return { state: hits.length ? '标题路径重名' : '目标条款缺失', matched: false, lines: [] };
      const s = hits[0],
        lines = [],
        ignored = [];
      const mainOnly = c.searchIn === 'requirement';
      if (s.lineNumbers) {
        const row = s.body.split('\n').at(-1);
        if (mainOnly && s.ruleTitle.includes(c.phrase))
          lines.push({ line: s.start, text: s.ruleTitle });
        else if (matchesTableRow(row, c.phrase)) {
          if (mainOnly) ignored.push({ line: s.start, text: row, reason: '规则之外的列' });
          else lines.push({ line: s.start, text: row });
        }
      } else {
        if (s.key !== '@preamble' && s.title.includes(c.phrase))
          lines.push({ line: s.start, text: s.title });
        for (const [n, text] of s.body.split('\n').entries()) {
          const line = s.bodyStart + n,
            reason = s.bodyExclusions?.[line];
          const matched = reason === '按编号单列的规则表'
            ? matchesTableRow(text, c.phrase)
            : text.includes(c.phrase);
          if (!matched) continue;
          if (mainOnly && reason) ignored.push({ line, text, reason });
          else lines.push({ line, text });
        }
      }
      const matched = c.expect === 'present' ? lines.length > 0 : lines.length === 0;
      return {
        state: matched
          ? '符合文本条件'
          : c.expect === 'present'
            ? '未找到指定表述'
            : '仍有待移除表述',
        matched,
        lines,
        ...(mainOnly ? { ignored } : {}),
        start: s.start,
        end: s.end,
      };
    }
    return checks.map((c) => ({ check: c, before: inspect(before, c), after: inspect(after, c) }));
  }
  function validate(bundle) {
    if (bundle?.schema !== 1 || !Array.isArray(bundle.decisions)) throw Error('评审文件格式有误');
    for (const k of ['beforeLabel', 'afterLabel'])
      if (typeof bundle[k] !== 'string' || !bundle[k].trim()) throw Error('请填写两个版本名称');
    if (bundle.beforeLabel === bundle.afterLabel) throw Error('两个版本名称相同，请区分基线与本版');
    validateChecks(bundle.checks ?? []);
    if (bundle.provenance !== undefined) {
      const p = bundle.provenance;
      if (p?.kind !== 'git') throw Error('版本来源格式有误');
      for (const s of [p.before, p.after]) {
        if (
          !s ||
          typeof s.commit !== 'string' ||
          !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s.commit) ||
          typeof s.path !== 'string' ||
          /^[a-z]:/i.test(s.path) ||
          s.path.includes('\\') ||
          /[\r\n\u0000]/.test(s.path) ||
          s.path.split('/').some((v) => !v || v === '.' || v === '..')
        )
          throw Error('版本来源需要完整提交号和仓库内路径');
      }
    }
    const changes = compare(bundle.before, bundle.after, bundle.rules);
    const byKey = new Map(changes.map((c) => [c.key, c]));
    const seen = new Set();
    let historicalKeys;
    for (const d of bundle.decisions) {
      if (!validDecision(d) || seen.has(d.key))
        throw Error('处置记录无效、重复或不属于当前差异');
      if (!byKey.has(d.key)) {
        // Keep decisions from older exports that treated comment drafts as changes.
        historicalKeys ??= new Set(
          compare(bundle.before, bundle.after, bundle.rules, { includeComments: true }).map((c) => c.key)
        );
        if (!historicalKeys.has(d.key)) throw Error('处置记录无效、重复或不属于当前差异');
      }
      seen.add(d.key);
    }
    if (bundle.priorDecisions !== undefined) {
      if (!Array.isArray(bundle.priorDecisions)) throw Error('前轮处置参考格式有误');
      const priorKeys = new Set();
      for (const d of bundle.priorDecisions) {
        if (!validDecision(d) || !byKey.has(d.key) || !d.key.startsWith('id:') ||
            priorKeys.has(d.key) || typeof d.fromLabel !== 'string' || !d.fromLabel.trim())
          throw Error('前轮处置参考无效、重复或不属于当前差异');
        priorKeys.add(d.key);
      }
    }
    return changes;
  }

  function continueReview(previous, next) {
    const oldChanges = validate(previous);
    const currentChanges = validate(next);
    const normalize = (text) => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (normalize(next.before) !== normalize(previous.before))
      throw Error('续审需保留原评审的基线正文；更换基线请开始新对照。');
    if (next.afterLabel.trim() === previous.afterLabel.trim())
      throw Error('请为新候选填写与上一轮不同的版本名称。');
    const previousKeys = new Set(oldChanges.map(({ key }) => key));
    const notes = new Map((previous.priorDecisions || []).map((d) => [d.key, d]));
    for (const { key, state, owner, note } of previous.decisions) {
      if (previousKeys.has(key) && (state !== '待核对' || owner.trim() || note.trim()))
        notes.set(key, { key, state, owner, note, fromLabel: previous.afterLabel });
    }
    const currentKeys = new Set(currentChanges.map(({ key }) => key));
    const priorDecisions = [...notes.values()].filter(d => d.key.startsWith('id:') && currentKeys.has(d.key));
    return {
      ...next,
      decisions: [],
      ...(previous.checks?.length ? { checks: structuredClone(previous.checks) } : {}),
      ...(priorDecisions.length ? { priorDecisions } : {}),
    };
  }

  function markdown(bundle) {
    const changes = validate(bundle);
    const clean = (value) =>
      String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/([\\`*_{}\[\]()#+.!|~-])/g, '\\$1')
        .replace(/[\r\n]+/g, ' ');
    const out = [
      '# 需求条款变更评审',
      '',
      '基线　' + clean(bundle.beforeLabel) + '　→　本版　' + clean(bundle.afterLabel),
      '',
      '差异条款 ' + changes.length + ' 项。',
      '',
    ];
    const byKey = new Map(bundle.decisions.map((d) => [d.key, d]));
    const prior = new Map((bundle.priorDecisions || []).map((d) => [d.key, d]));
    if (bundle.provenance) {
      out.push(
        '基线提交　' +
          bundle.provenance.before.commit +
          '　' +
          clean(bundle.provenance.before.path),
        '',
        '本版提交　' + bundle.provenance.after.commit + '　' + clean(bundle.provenance.after.path),
        ''
      );
    }
    for (const c of changes) {
      const d = byKey.get(c.key);
      out.push(
        '## ' + c.kind + ' · ' + clean((c.after || c.before).title),
        '',
        '处置　' + (d?.state || '待核对') + '　负责人　' + clean(d?.owner || '待定'),
        '',
        '处置依据或下一步　' + clean(d?.note || '待补充'),
        ''
      );
      const previous = prior.get(c.key);
      if (previous) {
        out.push(
          '前轮参考（' + clean(previous.fromLabel) + '）　' + previous.state +
            '　负责人　' + clean(previous.owner || '待定') + '　依据　' + clean(previous.note || '待补充'),
          ''
        );
      }
      for (const [name, s] of [
        ['基线', c.before],
        ['本版', c.after],
      ]) {
        if (!s) continue;
        out.push(
          '**' +
            name +
            '**　' +
            s.path.map(clean).join(' / ') +
            '（第 ' +
            s.start +
            '–' +
            s.end +
            ' 行）',
          '',
          ...s.body.split('\n').map((line) => '> ' + clean(line)),
          ''
        );
      }
      for (const r of impactEvidence(c)) {
        out.push('- 核对' + clean(r.area) + '　' + clean(r.question));
        for (const side of ['before', 'after']) {
          const name = side === 'before' ? '基线' : '本版';
          for (const changed of [true, false]) {
            const refs = r.lines.filter((l) => l.side === side && l.changed === changed);
            if (refs.length)
              out.push(
                '  - ' +
                  name +
                  ' · ' +
                  (changed ? '变更行' : '上下文') +
                  '　' +
                  refs
                    .map((l) => 'L' + l.line + '（' + l.hits.map(clean).join('、') + '）')
                    .join('，')
              );
          }
        }
      }
      out.push('');
    }
    const checks = evaluateChecks(bundle);
    if (checks.length) {
      out.push(
        '## 既有决定的文本核对',
        '',
        '按指定条款逐字查找，是否满足业务决定由评审人核对。',
        ''
      );
      for (const item of checks) {
        const c = item.check;
        out.push(
          '### ' +
            singleScope(c) +
            ' · ' +
            (c.expect === 'present' ? '保留' : '排除') +
            '「' +
            clean(c.phrase) +
            '」',
          '',
          '依据　' + clean(c.basis),
          ''
        );
        for (const [label, v] of [
          ['基线', item.before],
          ['本版', item.after],
        ]) {
          out.push(
            label + '　' + v.state + (v.start ? ' · 条款第 ' + v.start + '–' + v.end + ' 行' : ''),
            ''
          );
          for (const line of v.lines) out.push('> L' + line.line + '　' + clean(line.text), '');
          for (const line of v.ignored || [])
            out.push('范围外 · ' + line.reason + ' · L' + line.line + '　' + clean(line.text), '');
        }
      }
    }
    function singleScope(c) {
      return clean(c.clauseId || c.headingPath.join(' / '));
    }
    return out.join('\n');
  }
  function requirementsCSV(bundle, deliveryVersion = '') {
    const changes = validate(bundle);
    const version = deliveryVersion.trim() || bundle.afterLabel;
    const sections = parse(bundle.after).filter((s) => s.key.startsWith('id:'));
    if (!sections.length)
      throw Error('本版没有带稳定编号的条款。请使用 [编号] 标题，或含「编号、规则」的规则表。');
    const fields = (value) => {
      let text = String(value);
      if (/^\s*[=+@-]/.test(text)) text = "'" + text;
      return '"' + text.replaceAll('"', '""') + '"';
    };
    const decisions = new Map(bundle.decisions.map(({ key, state }) => [key, state]));
    const changesByKey = new Map(changes.map((change) => [change.key, change.kind]));
    const pendingRemovals = changes.filter(({ key, kind }) =>
      kind === '移除' && key.startsWith('id:') &&
      !['已处理', '接受变更'].includes(decisions.get(key))
    );
    const includeReview = sections.some((section) => changesByKey.has(section.key));
    const header = ['requirement_id', 'title', 'source_line', 'version', 'source_status'];
    if (includeReview) header.push('review_disposition', 'review_change');
    const rows = sections.map((s) => {
      const id = s.key.slice(3);
      let title = s.ruleTitle ?? s.title;
      if (s.ruleTitle === undefined && title === id) {
        title = s.body.split('\n').find(
          (line, index) => line.trim() && !s.bodyExclusions?.[s.bodyStart + index]
        )?.trim() || '';
      }
      const row = [
        id,
        title,
        s.start,
        version,
        s.ruleStatus || '',
      ];
      if (includeReview) {
        const kind = changesByKey.get(s.key);
        row.push(kind ? decisions.get(s.key) || '待核对' : '', kind || '');
      }
      return row;
    });
    return {
      count: sections.length,
      text: '\uFEFF' + [header, ...rows].map((row) => row.map(fields).join(',')).join('\r\n') + '\r\n',
      notice: pendingRemovals.length
        ? '另有 ' + pendingRemovals.length + ' 项编号条款移除待处理，请随 CSV 一并交接本轮 Markdown 或评审 JSON。'
        : '',
    };
  }
  const api = {
    defaultRules,
    states,
    parse,
    checkRules,
    compare,
    validate,
    continueReview,
    markdown,
    requirementsCSV,
    validateChecks,
    evaluateChecks,
    impactEvidence,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.SpecReview = api;
})();
