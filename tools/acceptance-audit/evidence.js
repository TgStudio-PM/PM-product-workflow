/* Match an unpacked journey report to the target version in an acceptance ledger. */
(function () {
  'use strict';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const reportReference = /^report\.json · (T\d+-C\d+)(?: · |$)/;
  async function digest(bytes) {
    const crypto =
      typeof module !== 'undefined' && module.exports
        ? require('node:crypto').webcrypto
        : globalThis.crypto;
    if (!crypto?.subtle) throw Error('当前环境无法计算 SHA-256，请用本地文件、localhost 或命令行');
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function checkRow(row, bundle, version, hasMatchingBatch) {
    const ref = reportReference.exec(row.evidence);
    if (!ref) return { state: 'other', detail: '其他形式依据，留给验收人核对' };
    const fail = (detail) => ({ state: 'failed', detail });
    if (!bundle) {
      if (hasMatchingBatch && row.runId)
        return { state: 'pending', detail: '另一个执行批次，待用对应证据包核对' };
      return fail('表内批次与所选证据包不符');
    }
    const { manifest, records, read } = bundle;
    const rows = records.get(ref[1]) || [];
    if (rows.length !== 1) return fail('报告中的记录编号缺失或重复：' + ref[1]);
    const r = rows[0];
    if (
      r.version !== version ||
      r.case_id !== row.caseId ||
      r.requirement_id !== row.requirementId ||
      !row.caseRevision ||
      r.case_revision !== row.caseRevision ||
      r.result !== row.rawResult ||
      r.evidence !== row.evidence
    )
      return fail('执行表与报告的版本、用例、需求、路径版本、结论或依据不一致');
    const linkedScreenshot = row.evidence.slice(ref[0].length);
    if (linkedScreenshot.startsWith('screenshots/') && linkedScreenshot !== r.screenshot)
      return fail('执行依据的最终画面与报告的画面字段不一致');
    if (!Array.isArray(r.steps)) return fail('报告缺少步骤列表');
    const shots = new Set();
    if (r.screenshot) {
      if (r.screenshot !== 'screenshots/' + r.id + '.png')
        return fail('最终画面路径与本条记录不符');
      shots.add(r.screenshot);
    }
    for (const step of r.steps) {
      if (!step || typeof step !== 'object') return fail('报告的步骤记录格式错误');
      if (!step.screenshot) continue;
      if (
        !Number.isSafeInteger(step.number) ||
        step.number < 1 ||
        step.screenshot !== 'screenshots/' + r.id + '-S' + step.number + '.png'
      )
        return fail('步骤画面路径与步骤编号不符');
      shots.add(step.screenshot);
    }
    const png = [137, 80, 78, 71, 13, 10, 26, 10];
    for (const name of shots) {
      let bytes;
      try {
        bytes = new Uint8Array(await read(name));
      } catch {
        return fail('找不到或无法读取画面 ' + name);
      }
      if (png.some((v, i) => bytes[i] !== v)) return fail('画面文件缺少 PNG 标识 ' + name);
      if (manifest.screenshotSha256 !== undefined) {
        const sha = manifest.screenshotSha256?.[name];
        if (typeof sha !== 'string' || !/^[a-f0-9]{64}$/.test(sha))
          return fail('报告缺少此画面的有效摘要 ' + name);
        if ((await digest(bytes)) !== sha) return fail('画面 SHA-256 与报告不同 ' + name);
      }
    }
    if (!shots.size)
      return { state: 'matched', screenshotCheck: 'record', detail: '记录匹配，报告未附截图', files: [] };
    const hasHashes = manifest.screenshotSha256 !== undefined;
    const detail = hasHashes
      ? shots.size + ' 张画面 SHA-256 与报告一致'
      : '旧包内 ' + shots.size + ' 张画面存在，未提供摘要';
    return { state: 'matched', screenshotCheck: hasHashes ? 'sha256' : 'png', detail, files: [...shots] };
  }
  async function readBundle(read) {
    let manifest;
    try {
      manifest = JSON.parse(decoder.decode(await read('report.json')));
    } catch {
      throw Error('无法读取证据目录根部的 report.json，请选解压后直接包含报告的目录');
    }
    if (
      manifest?.schema !== 1 ||
      typeof manifest.run_id !== 'string' ||
      !manifest.run_id ||
      !Array.isArray(manifest.results)
    )
      throw Error('所选 report.json 缺少可识别的路径复验记录与批次');
    const records = new Map();
    for (const item of manifest.results) {
      if (!item || typeof item.id !== 'string') throw Error('证据包的记录缺少编号');
      if (!records.has(item.id)) records.set(item.id, []);
      records.get(item.id).push(item);
    }
    return { manifest, records, read };
  }
  async function verify(report, input, source = report.sources?.runs || 'runs.csv') {
    if (report.attachments) throw Error('请从原始三张表重新执行检查');
    const readers = Array.isArray(input) ? input : [input];
    const bundles = new Map();
    for (const read of readers) {
      const bundle = await readBundle(read);
      const id = bundle.manifest.run_id;
      if (bundles.has(id)) throw Error('多个证据目录使用了同一个批次号：' + id);
      bundles.set(id, bundle);
    }
    const runIds = [...bundles.keys()];
    const next = structuredClone(report);
    const hasMatchingBatch = next.trace.some(
      (row) =>
        row.runLines.length === 1 &&
        bundles.has(row.runId) &&
        reportReference.test(row.evidence)
    );
    const selection = runIds.length === 1 ? { runId: runIds[0] } : { runIds };
    next.attachments = { ...selection, matched: 0, failed: 0, pending: 0, other: 0 };
    for (const row of next.trace) {
      if (row.runLines.length !== 1 || !row.evidence) continue;
      row.attachment = await checkRow(row, bundles.get(row.runId), report.version, hasMatchingBatch);
      const state = row.attachment.state;
      next.attachments[state]++;
      if (state !== 'failed' && state !== 'pending') continue;
      const pending = state === 'pending';
      next.issues.push({
        rule: pending ? '其他批次待核对' : '证据包不匹配',
        file: source,
        line: row.runLines[0],
        id: row.caseId,
        action: row.attachment.detail,
      });
      if (row.tableEvidenced) next.evidenced--;
      const cmp = next.comparison?.entries.find((c) => c.caseId === row.caseId);
      if (cmp) {
        cmp.recordedObservation = cmp.observation;
        cmp.observation = pending ? '本版另批证据待核对' : '本版证据包待复核';
      }
    }
    return next;
  }
  const api = { verify };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.EvidenceCheck = api;
})();
