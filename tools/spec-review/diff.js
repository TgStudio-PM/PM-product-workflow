/* Align exact lines, then mark character edits within paired replacement lines. */
(function () {
  'use strict';
  const LIMIT = 180000;
  const segmenter =
    typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter('zh', { granularity: 'grapheme' })
      : null;
  function sequence(text) {
    return segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text);
  }
  function operation(out, kind, values) {
    if (values.length) out.push({ kind, values });
  }
  function matches(left, right) {
    const width = right.length + 1,
      dp = new Uint32Array((left.length + 1) * width);
    for (let i = left.length - 1; i >= 0; i--) {
      for (let j = right.length - 1; j >= 0; j--) {
        const index = i * width + j;
        dp[index] =
          left[i] === right[j]
            ? 1 + dp[index + width + 1]
            : Math.max(dp[index + width], dp[index + 1]);
      }
    }
    const result = [];
    let i = 0,
      j = 0;
    while (i < left.length && j < right.length) {
      if (left[i] === right[j]) {
        result.push([i++, j++]);
        continue;
      }
      if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) i++;
      else j++;
    }
    return result;
  }
  function diff(left, right, limit = LIMIT) {
    let head = 0,
      tail = 0;
    while (head < left.length && head < right.length && left[head] === right[head]) head++;
    while (
      tail < left.length - head &&
      tail < right.length - head &&
      left[left.length - 1 - tail] === right[right.length - 1 - tail]
    )
      tail++;
    const a = left.slice(head, left.length - tail),
      b = right.slice(head, right.length - tail),
      out = [];
    operation(out, 'same', left.slice(0, head));
    const aligned = a.length && b.length && a.length * b.length <= limit ? matches(a, b) : [];
    let i = 0,
      j = 0;
    // Large unmatched blocks are shown in full, with bounded memory usage.
    for (const [x, y] of [...aligned, [a.length, b.length]]) {
      operation(out, 'old', a.slice(i, x));
      operation(out, 'new', b.slice(j, y));
      if (x < a.length) operation(out, 'same', [a[x]]);
      i = x + 1;
      j = y + 1;
    }
    operation(out, 'same', left.slice(left.length - tail));
    return out;
  }
  function lineSpans(a, b) {
    if (a === undefined || b === undefined) {
      return {
        before: a === undefined ? [] : [{ kind: 'old', text: a }],
        after: b === undefined ? [] : [{ kind: 'new', text: b }],
      };
    }
    if (a.length + b.length > 12000)
      return { before: [{ kind: 'old', text: a }], after: [{ kind: 'new', text: b }] };
    const parts = diff(sequence(a), sequence(b), 24000);
    function side(allowed) {
      const spans = [];
      for (const part of parts) {
        if (part.kind !== 'same' && part.kind !== allowed) continue;
        const value = part.values.join('');
        if (spans.at(-1)?.kind === part.kind) spans.at(-1).text += value;
        else spans.push({ kind: part.kind, text: value });
      }
      return spans;
    }
    return { before: side('old'), after: side('new') };
  }
  function compareLines(before, after, { highlight = true } = {}) {
    const a = before?.body ? before.body.split('\n') : [],
      b = after?.body ? after.body.split('\n') : [];
    const rows = [];
    let i = 0,
      j = 0,
      removed = [],
      added = [];
    function location(section, index) {
      return section.lineNumbers?.[index] ?? (section.bodyStart ?? section.start + 1) + index;
    }
    function flush() {
      for (let k = 0; k < Math.max(removed.length, added.length); k++) {
        const left = removed[k],
          right = added[k],
          spans = highlight
            ? lineSpans(left, right)
            : {
                before: left === undefined ? [] : [{ kind: 'old', text: left }],
                after: right === undefined ? [] : [{ kind: 'new', text: right }],
              };
        rows.push({
          changed: true,
          before: left === undefined ? null : { line: location(before, i++), spans: spans.before },
          after: right === undefined ? null : { line: location(after, j++), spans: spans.after },
        });
      }
      removed = [];
      added = [];
    }
    for (const part of diff(a, b)) {
      if (part.kind === 'old') {
        removed = removed.concat(part.values);
        continue;
      }
      if (part.kind === 'new') {
        added = added.concat(part.values);
        continue;
      }
      flush();
      for (const value of part.values) {
        const spans = [{ kind: 'same', text: value }];
        rows.push({
          changed: false,
          before: { line: location(before, i++), spans },
          after: { line: location(after, j++), spans },
        });
      }
    }
    flush();
    return rows;
  }
  const api = { compareLines };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ClauseDiff = api;
})();
