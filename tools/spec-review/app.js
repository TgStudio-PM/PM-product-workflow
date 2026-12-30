'use strict';
const el = (id) => document.getElementById(id);
let bundle = null,
  changes = [],
  selected = '',
  unsaved = false;
const fileLabels = new Map();
const readingFiles = new Map();
const status = (text) => {
  el('status').textContent = text;
};
const decision = (key) =>
  bundle.decisions.find((d) => d.key === key) || { key, state: '待核对', owner: '', note: '' };
for (const state of SpecReview.states) {
  el('state').add(new Option(state, state));
  el('filter').add(new Option(state, state));
}
el('filter').add(new Option('全部', ''), 0);
el('filter').value = '';
function detailDirty() {
  if (!bundle || !selected) return false;
  const d = decision(selected);
  return (
    el('state').value !== d.state || el('owner').value !== d.owner || el('note').value !== d.note
  );
}
function canLeave() {
  if (detailDirty()) {
    status('请先保存当前条款的处置。');
    return false;
  }
  if (guardReview.pending()) {
    status('请先将正在编辑的核对项加入清单，或清空草稿。');
    return false;
  }
  return true;
}
function renderPair(c) {
  const aligned = ClauseDiff.compareLines(c.before, c.after);
  const changed = aligned.filter((row) => row.changed);
  const rows = el('onlyChanged').checked ? changed : aligned;
  el('pair').replaceChildren(
    ...[
      ['基线', 'before'],
      ['本版', 'after'],
    ].map(([name, key]) => {
      const section = c[key],
        article = document.createElement('article'),
        meta = document.createElement('small');
      article.append(name);
      meta.textContent = section
        ? (section.path.join(' / ') || section.title) +
          ' · 第 ' +
          section.start +
          '–' +
          section.end +
          ' 行'
        : '此版无对应条款';
      article.append(meta);
      for (const row of rows) {
        const side = row[key];
        if (!side) continue;
        const line = document.createElement('div'),
          number = document.createElement('small'),
          content = document.createElement('span');
        line.className = 'diffLine';
        number.textContent = side.line;
        number.setAttribute('aria-label', '第 ' + side.line + ' 行');
        for (const part of side.spans) {
          const node = document.createElement(
            part.kind === 'old' ? 'del' : part.kind === 'new' ? 'ins' : 'span'
          );
          node.textContent = part.text;
          content.append(node);
        }
        line.append(number, content);
        article.append(line);
      }
      return article;
    })
  );
  const id = (c.after || c.before).key;
  const prefix = id.startsWith('id:') ? '条款 ' + id.slice(3) + ' · ' : '';
  el('diffNote').textContent =
    prefix +
    (changed.length
      ? '正文有 ' + changed.length + ' 行差异。旧文删除处与新文加入处已标记。'
      : '正文相同，请核对标题、条款位置或新增与移除情况。');
}
el('onlyChanged').onchange = () => {
  const c = changes.find((c) => c.key === selected);
  if (c) renderPair(c);
};
function render() {
  el('work').hidden = false;
  const filtered = changes.filter(
    (c) => !el('filter').value || decision(c.key).state === el('filter').value
  );
  if (!filtered.some((c) => c.key === selected)) selected = filtered[0]?.key || '';
  const processed = changes.filter((c) => decision(c.key).state !== '待核对').length;
  el('count').textContent = '差异 ' + changes.length + ' 项 · 已填写处置 ' + processed + ' 项';
  el('list').replaceChildren(
    ...filtered.map((c) => {
      const button = document.createElement('button');
      button.textContent =
        c.kind + ' · ' + (c.after || c.before).title + ' · ' + decision(c.key).state;
      button.setAttribute('aria-current', String(c.key === selected));
      button.onclick = () => {
        if (canLeave()) {
          selected = c.key;
          render();
        }
      };
      return button;
    })
  );
  el('detail').hidden = !selected;
  if (!selected) {
    el('list').textContent = changes.length ? '当前筛选无条款。' : '两个版本未发现条款差异。';
    return;
  }
  const c = changes.find((c) => c.key === selected);
  el('clause').textContent = c.kind + ' · ' + (c.after || c.before).title;
  renderPair(c);
  el('impacts').replaceChildren(
    ...SpecReview.impactEvidence(c).map((r) => {
      const li = document.createElement('li');
      li.textContent = r.area + ' · ' + r.question + '（命中 ' + r.hits.join('、') + '）';
      const details = document.createElement('details'),
        summary = document.createElement('summary');
      const changed = r.lines.filter((l) => l.changed);
      summary.textContent = changed.length
        ? '查看命中行 · 变更行 ' + changed.length + ' 处'
        : '查看命中行 · 仅在上下文中';
      details.append(summary);
      details.ontoggle = () => {
        if (!details.open || details.children.length > 1) return;
        for (const line of [...changed, ...r.lines.filter((l) => !l.changed)]) {
          const p = document.createElement('p');
          p.textContent =
            (line.side === 'before' ? '基线' : '本版') +
            ' L' +
            line.line +
            ' · ' +
            (line.changed ? '变更行' : '上下文') +
            ' · ' +
            line.hits.join('、') +
            '　' +
            line.text;
          details.append(p);
        }
      };
      li.append(details);
      return li;
    })
  );
  if (!c.impacts.length) el('impacts').textContent = '未命中核对词，请人工核对影响。';
  const d = decision(c.key);
  const prior = bundle.priorDecisions?.find((item) => item.key === c.key);
  el('priorDecision').hidden = !prior;
  el('priorDecision').textContent = prior
    ? '前轮参考（' + prior.fromLabel + '） · ' + prior.state +
      ' · 负责人 ' + (prior.owner || '待定') + ' · ' + (prior.note || '待补充')
    : '';
  el('state').value = d.state;
  el('owner').value = d.owner;
  el('note').value = d.note;
}
let filter = '';
el('filter').onchange = () => {
  if (!canLeave()) {
    el('filter').value = filter;
    return;
  }
  filter = el('filter').value;
  render();
};
function activate(next, keepFileLabels = false) {
  const nextChanges = SpecReview.validate(next);
  if (
    (unsaved || detailDirty() || guardReview.pending()) &&
    !confirm('替换当前评审？请先保存需要保留的处置记录。')
  )
    return;
  bundle = next;
  el('continueReview').hidden = false;
  changes = nextChanges;
  selected = '';
  unsaved = false;
  if (!keepFileLabels) fileLabels.clear();
  for (const k of ['before', 'after', 'beforeLabel', 'afterLabel']) el(k).value = next[k];
  el('deliveryVersion').value = '';
  el('rules').value = JSON.stringify(next.rules || SpecReview.defaultRules, null, 2);
  for (const side of ['before', 'after']) el(side + 'File').value = '';
  readingFiles.clear();
  filter = '';
  el('filter').value = '';
  el('setup').open = false;
  render();
  guardReview.reset();
  status(next.beforeLabel + ' → ' + next.afterLabel + '。评审进度可保存为 JSON。');
}
function fresh(data, rules) {
  return { ...data, schema: 1, rules, decisions: [] };
}
el('demo').onclick = () => activate(fresh(ReviewExample, SpecReview.defaultRules));
el('compare').onsubmit = (event) => {
  event.preventDefault();
  if (readingFiles.size) {
    status('正在读取 Markdown，请稍后开始对照。');
    return;
  }
  try {
    const data = Object.fromEntries(
      ['before', 'after', 'beforeLabel', 'afterLabel'].map((k) => [k, el(k).value])
    );
    const rules = el('rules').value.trim()
      ? JSON.parse(el('rules').value)
      : SpecReview.defaultRules;
    const next = fresh(data, rules);
    const followup = event.submitter?.id === 'continueReview';
    if (!followup) {
      activate(next, true);
      return;
    }
    if (!canLeave()) return;
    const continued = SpecReview.continueReview(bundle, next);
    activate(continued, true);
    if (bundle === continued) {
      unsaved = true;
      status('已开始续审，带入 ' + (continued.priorDecisions?.length || 0) +
        ' 条前轮处置参考。请记录本轮处置并保存评审 JSON。');
    }
  } catch (e) {
    status(e.message);
  }
};
for (const side of ['before', 'after']) {
  const label = el(side + 'Label');
  label.addEventListener('input', () => fileLabels.delete(side));
  el(side + 'File').onchange = async () => {
    const input = el(side + 'File'),
      file = input.files[0];
    readingFiles.delete(side);
    if (!file) return;
    readingFiles.set(side, file);
    const isCurrent = () => readingFiles.get(side) === file && input.files[0] === file;
    try {
      const text = await file.text();
      if (!isCurrent()) return;
      el(side).value = text;
      if (!label.value.trim() || label.value === fileLabels.get(side)) {
        label.value = file.name;
        fileLabels.set(side, file.name);
      }
      status('已读入 ' + file.name + '，点击开始对照后使用新输入。');
    } catch (e) {
      if (isCurrent()) status(e.message);
    } finally {
      if (readingFiles.get(side) === file) readingFiles.delete(side);
    }
  };
}
el('resolve').onsubmit = (event) => {
  event.preventDefault();
  const d = {
    key: selected,
    state: el('state').value,
    owner: el('owner').value.trim(),
    note: el('note').value.trim(),
  };
  if (d.state !== '待核对' && (!d.owner || !d.note)) {
    status('记录处置需要填写负责人及依据或下一步。');
    return;
  }
  bundle.decisions = bundle.decisions.filter((row) => row.key !== selected).concat(d);
  unsaved = true;
  render();
  status('本条处置已记录，请保存评审 JSON 以便续作。');
};
function download(filename, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
el('backup').onclick = () => {
  if (canLeave()) {
    download('spec-review.json', JSON.stringify(bundle, null, 2), 'application/json');
    unsaved = false;
  }
};
el('report').onclick = () => {
  if (canLeave())
    download('spec-review.md', SpecReview.markdown(bundle), 'text/markdown;charset=utf-8');
};
el('restore').onclick = () => el('bundleFile').click();
el('requirements').onclick = () => {
  if (!canLeave()) return;
  if (readingFiles.size) {
    status('正在读取 Markdown，请先完成对照，再导出需求 CSV。');
    return;
  }
  const documentsChanged = ['before', 'after'].some(
    (k) => el(k).value !== bundle[k].replace(/\r\n?/g, '\n')
  );
  const labelsChanged = ['beforeLabel', 'afterLabel'].some(
    (k) => el(k).value !== bundle[k].replace(/[\r\n]/g, '')
  );
  if (documentsChanged || labelsChanged) {
    status('版本输入已变更，请先开始对照，再导出需求 CSV。');
    return;
  }
  try {
    const file = SpecReview.requirementsCSV(bundle, el('deliveryVersion').value);
    download('requirements.csv', file.text, 'text/csv;charset=utf-8');
    status('已导出本版全部 ' + file.count + ' 条带编号需求，包含未变化条款，可用于关联验收用例。' + file.notice);
  } catch (error) {
    status(error.message);
  }
};
el('bundleFile').onchange = async () => {
  const input = el('bundleFile');
  const file = input.files[0];
  if (!file) return;
  const activeReview = bundle;
  const isCurrent = () => bundle === activeReview && input.files[0] === file;
  try {
    const text = await file.text();
    if (isCurrent()) activate(JSON.parse(text));
  } catch (e) {
    if (isCurrent()) status('导入失败，当前评审已保留。' + e.message);
  } finally {
    if (input.files[0] === file) input.value = '';
  }
};
const guardReview = setupGuardReview({
  getBundle: () => bundle,
  replaceChecks: (checks) => {
    bundle.checks = checks;
    unsaved = true;
  },
  download,
  message: status,
});
window.addEventListener('beforeunload', (e) => {
  if (unsaved || detailDirty() || guardReview.pending()) e.preventDefault();
});
