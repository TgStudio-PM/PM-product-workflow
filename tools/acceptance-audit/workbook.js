/* Keep worksheet row numbers when cells contain line breaks. */
(function () {
  'use strict';
  const core =
    typeof module !== 'undefined' && module.exports
      ? require('./audit')
      : globalThis.AcceptanceAudit;
  const names = {
    requirements: ['需求清单', '需求', 'requirements'],
    cases: ['验收用例', '用例', 'cases'],
    runs: ['执行记录', '执行', 'runs'],
  };
  function cell(value) {
    if (value === null || value === undefined) return '';
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
    return String(value);
  }
  function headerRow(sheet, kind) {
    const index = sheet.data.slice(0, 50).findIndex((values) => {
      const columns = (values || []).map((v) => core.canonicalName(cell(v)));
      return core.headers[kind].every((k) => columns.includes(k));
    });
    return index < 0 ? null : index + 1;
  }
  function suggest(sheets, kind) {
    const candidates = sheets
      .map((s, index) => ({ index, row: headerRow(s, kind), name: s.sheet.toLowerCase() }))
      .filter((x) => x.row);
    const named = candidates.filter((x) => names[kind].includes(x.name));
    if (named.length === 1) return named[0];
    if (candidates.length === 1) return candidates[0];
    return null;
  }
  function source(filename, sheet, start) {
    if (!Number.isSafeInteger(start) || start < 1 || start > sheet.data.length)
      throw Error(sheet.sheet + ' 的表头行号无效');
    const head = Array.from(sheet.data[start - 1] || [], cell);
    let width = head.length;
    while (width && !head[width - 1].trim()) width--;
    const rows = [{ line: start, cells: head.slice(0, width) }];
    for (let index = start; index < sheet.data.length; index++) {
      const values = Array.from(sheet.data[index] || [], cell);
      if (!values.some((s) => s.trim())) continue;
      if (values.slice(width).some((s) => s.trim()))
        throw Error(sheet.sheet + ' 第 ' + (index + 1) + ' 行有数据超出表头，请核对表头行和列数');
      const cells = Array.from({ length: width }, (_, i) => values[i] || '');
      rows.push({ line: index + 1, cells });
    }
    return { name: filename + ' / ' + sheet.sheet, rows };
  }
  const api = { headerRow, suggest, source };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.WorkbookInput = api;
})();
