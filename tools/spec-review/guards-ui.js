'use strict';
function setupGuardReview({ getBundle, replaceChecks, download, message }) {
  const node = (id) => document.getElementById(id);
  const pending = () => Boolean(node('guardPhrase').value || node('guardBasis').value);
  function scopes() {
    const bundle = getBundle();
    const all = [...SpecReview.parse(bundle.after), ...SpecReview.parse(bundle.before)];
    const choices = new Map();
    for (const s of all) {
      if (!s.path.length) continue;
      const scope = s.key.startsWith('id:')
        ? { clauseId: s.key.slice(3) }
        : { headingPath: s.path };
      const value = JSON.stringify(scope);
      if (!choices.has(value))
        choices.set(
          value,
          new Option((scope.clauseId ? scope.clauseId + ' · ' : '') + s.path.join(' / '), value)
        );
    }
    node('guardScope').replaceChildren(...choices.values());
  }
  function render() {
    const data = SpecReview.evaluateChecks(getBundle());
    node('guardRows').replaceChildren(
      ...data.map(({ check, before, after }) => {
        const item = document.createElement('article'),
          title = document.createElement('h3'),
          basis = document.createElement('p');
        title.textContent =
          (check.clauseId || check.headingPath.join(' / ')) +
          ' · ' +
          (check.expect === 'present' ? '保留' : '排除') +
          '「' +
          check.phrase +
          '」';
        basis.textContent =
          '依据　' +
          check.basis +
          ' · ' +
          (check.searchIn === 'requirement' ? '条款正文或规则列' : '完整条款');
        item.append(title, basis);
        for (const [name, side] of [
          ['基线', before],
          ['本版', after],
        ]) {
          const details = document.createElement('details'),
            summary = document.createElement('summary');
          summary.textContent =
            name +
            ' · ' +
            side.state +
            (side.start ? ' · 条款行 ' + side.start + '–' + side.end : '');
          details.append(summary);
          for (const line of side.lines) {
            const p = document.createElement('p');
            p.textContent = 'L' + line.line + '　' + line.text;
            details.append(p);
          }
          if (!side.lines.length) {
            const p = document.createElement('p');
            p.textContent = '此版本无命中原文行。';
            details.append(p);
          }
          for (const line of side.ignored || []) {
            const p = document.createElement('p');
            p.textContent = '范围外 · ' + line.reason + ' · L' + line.line + '　' + line.text;
            details.append(p);
          }
          item.append(details);
        }
        const remove = document.createElement('button');
        remove.className = 'secondary';
        remove.textContent = '移除核对项';
        remove.onclick = () => {
          replaceChecks(getBundle().checks.filter((c) => c.id !== check.id));
          render();
          message('已移除此核对项。');
        };
        item.append(remove);
        return item;
      })
    );
    node('saveGuards').disabled = !data.length;
  }
  node('addGuard').onsubmit = (e) => {
    e.preventDefault();
    try {
      if (!node('guardScope').value)
        throw Error('当前文档没有具名条款，请先提供标题或带编号的规则表');
      const item = {
        id: crypto.randomUUID(),
        ...JSON.parse(node('guardScope').value),
        expect: node('guardExpect').value,
        searchIn: node('guardSearchIn').value,
        phrase: node('guardPhrase').value,
        basis: node('guardBasis').value.trim(),
      };
      replaceChecks(SpecReview.validateChecks([...(getBundle().checks || []), item]));
      node('guardPhrase').value = '';
      node('guardBasis').value = '';
      render();
      message('已对照两版重新检查。');
    } catch (error) {
      message(error.message);
    }
  };
  node('saveGuards').onclick = () =>
    download(
      'review-checks.json',
      JSON.stringify({ schema: 1, checks: getBundle().checks }, null, 2),
      'application/json'
    );
  node('loadGuards').onclick = () => node('guardFile').click();
  node('guardFile').onchange = async () => {
    const input = node('guardFile');
    const file = input.files[0];
    if (!file) return;
    const activeReview = getBundle();
    const isCurrent = () => getBundle() === activeReview && input.files[0] === file;
    try {
      const text = await file.text();
      if (!isCurrent()) return;
      const data = JSON.parse(text.replace(/^\uFEFF/, ''));
      if (data?.schema !== 1) throw Error('核对清单版本有误');
      const checked = SpecReview.validateChecks(data.checks);
      if (activeReview.checks?.length && !confirm('用导入的清单替换当前核对项？')) return;
      replaceChecks(checked);
      render();
      message('已导入 ' + checked.length + ' 条核对项。');
    } catch (error) {
      if (isCurrent()) message('导入失败，当前清单已保留。' + error.message);
    } finally {
      if (input.files[0] === file) input.value = '';
    }
  };
  return {
    pending,
    reset() {
      node('addGuard').reset();
      scopes();
      render();
    },
  };
}
