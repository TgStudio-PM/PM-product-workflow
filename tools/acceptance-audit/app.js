'use strict';
const el = (id) => document.getElementById(id);
const files = ['requirements', 'cases', 'runs'];
let sheets = [],
  workbookReading = false,
  workbookEpoch = 0;
let columnProfile = null;
let columnRevision = 0;
const sheetLabels = { requirements: '需求清单', cases: '验收用例', runs: '执行记录' };
let report = null,
  activeData = null,
  revision = 0;
const page = { issues: 0, trace: 0, compare: 0, scope: 0 },
  pageSize = 50;
function slicePage(group, rows) {
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  page[group] = Math.max(0, Math.min(page[group], pages - 1));
  el(group + 'Pager').hidden = pages <= 1;
  el(group + 'Page').textContent = '第 ' + (page[group] + 1) + ' / ' + pages + ' 页';
  el(group + 'Prev').disabled = page[group] === 0;
  el(group + 'Next').disabled = page[group] === pages - 1;
  return rows.slice(page[group] * pageSize, (page[group] + 1) * pageSize);
}
for (const group of ['issues', 'trace', 'compare', 'scope']) {
  for (const [button, step] of [
    ['Prev', -1],
    ['Next', 1],
  ]) {
    el(group + button).onclick = () => {
      page[group] += step;
      if (group === 'issues') showRows();
      else if (group === 'trace') showTrace();
      else if (group === 'compare') showComparison();
      else showScope();
    };
  }
}
function invalidate() {
  revision++;
  report = null;
  activeData = null;
  el('result').hidden = true;
  el('comparePanel').hidden = true;
  el('scopePanel').hidden = true;
  el('status').textContent = '输入已变更，请重新检查。';
}
el('inputs').addEventListener('input', invalidate);
el('previousSnapshot').onchange = () => {
  el('clearSnapshot').hidden = !el('previousSnapshot').files.length;
};
el('clearSnapshot').onclick = () => {
  el('previousSnapshot').value = '';
  el('previousSnapshot').onchange();
  invalidate();
};
el('evidenceDir').onchange = () => {
  el('clearEvidence').hidden = !el('evidenceDir').files.length;
};
el('clearEvidence').onclick = () => {
  el('evidenceDir').value = '';
  el('evidenceDir').onchange();
  invalidate();
};
function reflectMode() {
  const excel = el('inputMode').value === 'xlsx';
  const csv = el('inputMode').value === 'csv';
  el('csvPanel').hidden = !csv;
  el('xlsxPanel').hidden = !excel;
  el('examplePanel').hidden = excel || csv;
  el('encodingLabel').hidden = !csv;
  for (const input of el('xlsxPanel').querySelectorAll('input,select')) input.disabled = !excel;
  for (const input of el('csvPanel').querySelectorAll('input')) input.disabled = !csv;
}
el('inputMode').onchange = reflectMode;
function sheetControls() {
  el('sheetMap').replaceChildren(
    ...files.map((kind) => {
      const group = document.createElement('div');
      const label = document.createElement('label'),
        select = document.createElement('select');
      select.id = 'sheet-' + kind;
      label.append(sheetLabels[kind] + '工作表', select);
      select.add(new Option('选择工作表', ''));
      sheets.forEach((sheet, i) => select.add(new Option(sheet.sheet, String(i))));
      const rowLabel = document.createElement('label'),
        row = document.createElement('input');
      row.type = 'number';
      row.min = '1';
      row.value = '1';
      row.id = 'header-' + kind;
      rowLabel.append('表头行', row);
      const guess = WorkbookInput.suggest(sheets, kind);
      if (guess) {
        select.value = String(guess.index);
        row.value = String(guess.row);
      }
      select.onchange = () => {
        if (select.value !== '')
          row.value = String(WorkbookInput.headerRow(sheets[Number(select.value)], kind) || 1);
      };
      group.append(label, rowLabel);
      return group;
    })
  );
}
el('xlsxFile').onchange = async () => {
  const epoch = ++workbookEpoch,
    file = el('xlsxFile').files[0];
  sheets = [];
  workbookReading = Boolean(file);
  el('sheetMap').replaceChildren();
  if (!file) return;
  el('status').textContent = '正在本机读取工作簿。';
  try {
    const parsed = await readXlsxFile(file, {
      worker: false,
      trim: false,
      parseNumber: (text) => text,
    });
    if (epoch !== workbookEpoch) return;
    sheets = parsed;
    sheetControls();
    reflectMode();
    if (el('inputMode').value === 'xlsx')
      el('status').textContent = '已读取 ' + sheets.length + ' 个工作表，请核对映射与目标版本。';
  } catch (error) {
    if (epoch === workbookEpoch && el('inputMode').value === 'xlsx')
      el('status').textContent = '工作簿读取失败，请检查是否为可打开的 .xlsx。' + error.message;
  } finally {
    if (epoch === workbookEpoch) workbookReading = false;
  }
};
function workbookSources() {
  if (workbookReading) throw Error('工作簿仍在读取，请稍后检查。');
  if (!sheets.length) throw Error('请先选择 .xlsx 工作簿');
  const selected = new Set(),
    data = {};
  for (const kind of files) {
    const index = el('sheet-' + kind).value;
    if (index === '') throw Error('请选择' + sheetLabels[kind] + '工作表');
    if (selected.has(index)) throw Error('请为三类输入分别选择不同的工作表');
    selected.add(index);
    data[kind] = WorkbookInput.source(
      el('xlsxFile').files[0].name,
      sheets[Number(index)],
      Number(el('header-' + kind).value)
    );
  }
  return data;
}
async function inputs() {
  const mode = el('inputMode').value;
  if (mode === 'example') return { data: AuditExample, source: '虚构示例' };
  if (mode === 'xlsx') return { data: workbookSources(), source: '本地工作簿' };
  const encoding = el('encoding').value;
  const entries = await Promise.all(
    files.map(async (name) => {
      const file = el(name).files[0];
      if (!file) throw Error('请选择 ' + name + '.csv');
      try {
        const decoded = ColumnMap.decode(await file.arrayBuffer(), encoding);
        return [
          name,
          { name: file.name, rows: AcceptanceAudit.readCSV(decoded.text) },
          decoded.encoding,
        ];
      } catch (error) {
        throw Error(file.name + ' · ' + error.message);
      }
    })
  );
  return {
    data: Object.fromEntries(entries.map(([k, v]) => [k, v])),
    source: '本地文件 · ' + [...new Set(entries.map((e) => e[2]))].join('、'),
  };
}
function columnControls() {
  const holder = el('columnControls');
  el('exportColumns').disabled = !columnProfile;
  el('resetColumns').disabled = !columnProfile;
  holder.replaceChildren();
  if (!columnProfile) return;
  for (const kind of files) {
    const t = columnProfile.tables[kind],
      box = document.createElement('fieldset'),
      legend = document.createElement('legend');
    legend.textContent = sheetLabels[kind];
    box.append(legend);
    for (const field of ColumnMap.fields(kind)) {
      const label = document.createElement('label'),
        select = document.createElement('select');
      select.id = 'map-' + kind + '-' + field;
      const required = AcceptanceAudit.headers[kind].includes(field);
      label.append(ColumnMap.labels[field] + (required ? '（必选）' : '（可选）'), select);
      select.add(new Option(required ? '选择原表列' : '忽略', ''));
      t.header.forEach((h, i) =>
        select.add(new Option(i + 1 + ' · ' + (h || '空表头'), String(i)))
      );
      select.value = Object.hasOwn(t.assign, field) ? String(t.assign[field]) : '';
      select.onchange = () => {
        supersedeColumnImport();
        if (select.value === '') delete t.assign[field];
        else t.assign[field] = Number(select.value);
      };
      box.append(label);
    }
    holder.append(box);
  }
}
function supersedeColumnImport() {
  el('columnFile').value = '';
  return ++columnRevision;
}
el('inspectColumns').onclick = async () => {
  const inputRevision = revision;
  const request = supersedeColumnImport();
  const isCurrent = () => request === columnRevision && inputRevision === revision;
  try {
    const { data } = await inputs();
    if (!isCurrent()) return;
    const suggested = ColumnMap.suggest(data);
    if (
      columnProfile &&
      JSON.stringify(columnProfile) !== JSON.stringify(suggested) &&
      !confirm('重新读取并替换当前列配置？')
    )
      return;
    columnProfile = suggested;
    columnControls();
    invalidate();
    el('columnStatus').textContent = '已读取表头，请补齐所需列后检查。';
  } catch (error) {
    if (isCurrent()) el('columnStatus').textContent = error.message;
  }
};
el('resetColumns').onclick = () => {
  supersedeColumnImport();
  columnProfile = null;
  columnControls();
  invalidate();
  el('columnStatus').textContent = '已恢复按标准列名检查。';
};
el('exportColumns').onclick = () => {
  try {
    ColumnMap.validate(columnProfile);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(columnProfile, null, 2)], { type: 'application/json' })
    );
    a.download = 'acceptance-columns.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  } catch (error) {
    el('columnStatus').textContent = error.message;
  }
};
el('importColumns').onclick = () => el('columnFile').click();
el('columnFile').onchange = async () => {
  const input = el('columnFile');
  const file = input.files[0];
  if (!file) return;
  const request = ++columnRevision;
  const isCurrent = () => request === columnRevision && input.files[0] === file;
  try {
    const text = await file.text();
    if (!isCurrent()) return;
    const profile = ColumnMap.validate(JSON.parse(text.replace(/^\uFEFF/, '')));
    if (columnProfile && !confirm('替换当前列配置？')) return;
    columnProfile = profile;
    columnControls();
    invalidate();
    el('columnStatus').textContent = '配置已载入，检查时会核对实际表头和顺序。';
  } catch (error) {
    if (isCurrent())
      el('columnStatus').textContent = '导入失败，原配置已保留。' + error.message;
  } finally {
    if (input.files[0] === file) input.value = '';
  }
};
function showRows() {
  const rows = report.issues.filter((i) => !el('filter').value || i.rule === el('filter').value);
  el('rows').replaceChildren(
    ...slicePage('issues', rows).map((i) => {
      const tr = document.createElement('tr');
      for (const value of [i.rule, i.file + (i.line ? ' · ' + i.line : ''), i.id, i.action]) {
        tr.insertCell().textContent = value;
      }
      return tr;
    })
  );
  el('note').textContent =
    '筛选共 ' +
    rows.length +
    ' 项。' +
    (report.attachments
      ? '证据包匹配 ' +
        report.attachments.matched +
        ' 条，异常 ' +
        report.attachments.failed +
        ' 条，其他批次待核对 ' +
        report.attachments.pending +
        ' 条，其他形式依据 ' +
        report.attachments.other +
        ' 条。'
      : '依据栏只检查是否填写，验收人需核对证据内容。');
}
function showTrace() {
  const query = el('traceSearch').value.trim().toLowerCase();
  const matches = report.trace.filter((t) =>
    [
      t.requirementId,
      t.requirementTitle,
      t.caseId,
      t.scenario,
      t.evidence,
      t.state,
      t.runId || '',
      AcceptanceAudit.duplicateRunNotes(t.duplicateRuns),
    ].some((value) => value.toLowerCase().includes(query))
  );
  el('traceCount').textContent =
    '匹配 ' + matches.length + ' 条。' + AcceptanceAudit.sourceNote(report.sources) + '。';
  el('traceRows').replaceChildren(
    ...slicePage('trace', matches).map((t) => {
      const tr = document.createElement('tr');
      const columns = [
        [
          t.requirementId,
          t.requirementTitle,
          t.sourceStatus,
          t.reviewDisposition ? '本轮评审 ' + t.reviewDisposition : '',
          t.reviewChange ? '评审变更 ' + t.reviewChange : '',
          t.requirementVersion,
          t.requirementLine ? '行 ' + t.requirementLine : '无唯一需求行',
          t.sourceLine ? '条款原文行 ' + t.sourceLine : '',
        ],
        [t.caseId, t.scenario, t.caseLine ? '行 ' + t.caseLine : ''],
        [t.state, t.runLines.length ? '行 ' + t.runLines.join('、') : ''],
        [
          AcceptanceAudit.duplicateRunNotes(t.duplicateRuns) || t.evidence || '—',
          t.runId ? '批次 ' + t.runId : '',
          t.attachment?.detail,
        ],
        [t.otherVersions.join('、') || '—'],
      ];
      for (const column of columns)
        tr.insertCell().textContent = column.filter(Boolean).join(' · ') || '—';
      return tr;
    })
  );
}
el('traceSearch').oninput = () => {
  page.trace = 0;
  showTrace();
};
function comparisonObservations(entry) {
  return [entry.observation, entry.recordedObservation].filter(Boolean);
}
function showComparison() {
  const data = report.comparison;
  const observation = el('compareFilter').value;
  const filtered = data.entries.filter((c) => !observation || comparisonObservations(c).includes(observation));
  el('compareNote').textContent =
    data.baseline +
    ' → ' +
    report.version +
    '。基线执行 ' +
    data.baselineRuns +
    ' 条，当前筛选 ' +
    filtered.length +
    ' 个用例。没有路径版本时仅按相同编号呈现记录。';
  const description = (v) =>
    [
      v.result,
      v.lines.length ? '行 ' + v.lines.join('、') : '',
      v.evidence,
      v.runId ? '批次 ' + v.runId : '',
      v.revision ? '执行路径 ' + v.revision : '',
      AcceptanceAudit.duplicateRunNotes(v.duplicateRuns),
    ]
      .filter(Boolean)
      .join(' · ');
  el('compareRows').replaceChildren(
    ...slicePage('compare', filtered).map((c) => {
      const tr = document.createElement('tr');
      for (const text of [
        c.caseId + ' · ' + c.scenario,
        description(c.before),
        description(c.after),
        comparisonObservations(c).join(' · '),
        c.caseRevision ? c.match + ' · 当前用例路径 ' + c.caseRevision : c.match,
      ])
        tr.insertCell().textContent = text;
      return tr;
    })
  );
}
el('compareFilter').onchange = () => {
  page.compare = 0;
  showComparison();
};
function showScope() {
  const cmp = report.scopeChanges;
  const entries =
    el('scopeFilter').value === 'all'
      ? cmp.entries
      : cmp.entries.filter((e) => e.changes.length || e.carryForward);
  el('scopeNote').textContent =
    cmp.beforeVersion +
    ' → ' +
    cmp.afterVersion +
    '，' +
    cmp.changed +
    ' 个编号有变化或待核对，另有 ' +
    cmp.carriedForward +
    ' 个状态未变但仍需处理的需求或用例。上轮源表　' +
    AcceptanceAudit.sourceNote(cmp.beforeSources) +
    '。本轮源表　' +
    AcceptanceAudit.sourceNote(cmp.afterSources) +
    '。';
  el('scopeRows').replaceChildren(
    ...slicePage('scope', entries).map((e) => {
      const tr = document.createElement('tr');
      for (const value of [
        (e.type === 'cases' ? '用例' : '需求') + ' ' + (e.id || '（空）'),
        e.changes.join('、') || e.carryForward || '记录一致',
        ScopeHistory.side(e.before, e.type),
        ScopeHistory.side(e.after, e.type),
      ])
        tr.insertCell().textContent = value;
      return tr;
    })
  );
}
el('scopeFilter').onchange = () => {
  page.scope = 0;
  showScope();
};
function render(checked, source, data) {
  report = checked;
  activeData = data;
  const metrics = [
    ['需求有用例', report.covered + ' / ' + report.requirements],
    ['有依据的通过用例', report.evidenced + ' / ' + report.cases, AcceptanceAudit.uncheckedEvidenceNote(report)],
    ['待核对事项', report.issues.length],
  ];
  el('metrics').replaceChildren(
    ...metrics.map(([label, value, note]) => {
      const box = document.createElement('div'),
        number = document.createElement('strong');
      number.textContent = value;
      box.append(label, number);
      if (note) {
        const detail = document.createElement('small');
        detail.textContent = note;
        box.append(detail);
      }
      return box;
    })
  );
  el('filter').replaceChildren(
    new Option('全部', ''),
    ...[...new Set(report.issues.map((i) => i.rule))].map((r) => new Option(r, r))
  );
  page.issues = 0;
  page.trace = 0;
  showRows();
  el('traceSearch').value = '';
  showTrace();
  el('comparePanel').hidden = !report.comparison;
  if (report.comparison) {
    page.compare = 0;
    el('compareFilter').replaceChildren(
      new Option('全部', ''),
      ...[...new Set(report.comparison.entries.flatMap(comparisonObservations))].map(
        (value) => new Option(value, value)
      )
    );
    showComparison();
  }
  el('result').hidden = false;
  el('scopePanel').hidden = !report.scopeChanges;
  if (report.scopeChanges) {
    page.scope = 0;
    el('scopeFilter').value = 'changed';
    showScope();
  }
  el('status').textContent =
    source +
    ' · ' +
    report.version +
    ' · 匹配执行 ' +
    report.selectedRuns +
    ' 条，另有其他版本 ' +
    report.otherVersionRuns +
    ' 条。';
}
el('inputs').onsubmit = async (event) => {
  event.preventDefault();
  invalidate();
  if (el('columnFile').files.length) {
    el('status').textContent = '列配置仍在读取，请完成确认后重新检查。';
    return;
  }
  const request = revision;
  try {
    const { data, source } = await inputs();
    if (revision !== request) return;
    const mapped = columnProfile ? ColumnMap.apply(data, columnProfile) : data;
    let checked = AcceptanceAudit.audit(mapped, el('version').value, el('baseline').value);
    const chosen = Array.from(el('evidenceDir').files);
    if (chosen.length) {
      const local = new Map(
        chosen.map((file) => [file.webkitRelativePath.split('/').slice(1).join('/'), file])
      );
      const childReports = [...local.keys()].filter((name) => /^[^/]+\/report\.json$/.test(name));
      const prefixes = local.has('report.json') || !childReports.length
        ? ['']
        : childReports.map((name) => name.slice(0, -'report.json'.length));
      checked = await EvidenceCheck.verify(
        checked,
        prefixes.map((prefix) => async (name) => {
          const file = local.get(prefix + name);
          if (!file) throw Error('文件缺失');
          return file.arrayBuffer();
        })
      );
    }
    const previous = el('previousSnapshot').files[0];
    if (previous) {
      const baseline = JSON.parse(ColumnMap.decode(await previous.arrayBuffer(), 'auto').text);
      checked.scopeChanges = ScopeHistory.compare(baseline, ScopeHistory.snapshot(mapped, checked));
    }
    if (revision === request) render(checked, source, mapped);
  } catch (error) {
    if (revision === request) el('status').textContent = error.message;
  }
};
el('demo').onclick = () => {
  invalidate();
  columnRevision++;
  el('inputs').reset();
  el('clearEvidence').hidden = true;
  el('clearSnapshot').hidden = true;
  columnProfile = null;
  columnControls();
  el('columnStatus').textContent = '';
  el('mappingPanel').open = false;
  el('inputMode').value = 'example';
  workbookEpoch++;
  workbookReading = false;
  sheets = [];
  el('sheetMap').replaceChildren();
  reflectMode();
  el('version').value = 'v1.2';
  render(AcceptanceAudit.audit(AuditExample, el('version').value), '虚构示例', AuditExample);
};
el('filter').onchange = () => {
  page.issues = 0;
  showRows();
};
el('save').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(
    new Blob([AcceptanceAudit.markdown(report)], { type: 'text/markdown;charset=utf-8' })
  );
  link.download = 'acceptance-audit.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1500);
};
el('saveSnapshot').onclick = () => {
  const snapshot = ScopeHistory.snapshot(activeData, report);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' })
  );
  link.download = 'acceptance-snapshot.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1500);
};
