// Line diff for the history view. Plain LCS over the lines that differ (after
// trimming the common head and tail), which is plenty for artifact-sized text.

export type DiffOp = 'same' | 'add' | 'del';

export interface DiffLine {
  op: DiffOp;
  text: string;
  /** 1-based line numbers in the old and new text (missing on the side the line isn't in). */
  a?: number;
  b?: number;
}

/** Above this many cells the middle is shown as a block replace instead of diffed. */
const MAX_CELLS = 4_000_000;

const split = (s: string) => (s === '' ? [] : s.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n'));

export function lineDiff(before: string, after: string): DiffLine[] {
  const A = split(before);
  const B = split(after);
  let head = 0;
  while (head < A.length && head < B.length && A[head] === B[head]) head++;
  let tail = 0;
  while (tail < A.length - head && tail < B.length - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) tail++;

  const out: DiffLine[] = [];
  for (let i = 0; i < head; i++) out.push({ op: 'same', text: A[i], a: i + 1, b: i + 1 });

  const a = A.slice(head, A.length - tail);
  const b = B.slice(head, B.length - tail);
  const n = a.length;
  const m = b.length;
  if (n * m > MAX_CELLS) {
    a.forEach((text, i) => out.push({ op: 'del', text, a: head + i + 1 }));
    b.forEach((text, j) => out.push({ op: 'add', text, b: head + j + 1 }));
  } else if (n > 0 || m > 0) {
    // lcs[i][j] = LCS length of a[i..] and b[j..], flattened.
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) {
        out.push({ op: 'same', text: a[i], a: head + i + 1, b: head + j + 1 });
        i++;
        j++;
      } else if (i < n && (j === m || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
        // Removals before additions, as diffs usually read.
        out.push({ op: 'del', text: a[i], a: head + i + 1 });
        i++;
      } else {
        out.push({ op: 'add', text: b[j], b: head + j + 1 });
        j++;
      }
    }
  }

  for (let k = tail; k > 0; k--) {
    out.push({ op: 'same', text: A[A.length - k], a: A.length - k + 1, b: B.length - k + 1 });
  }
  return out;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.op === 'add') added++;
    else if (l.op === 'del') removed++;
  }
  return { added, removed };
}

export type DiffHunk = { kind: 'lines'; lines: DiffLine[] } | { kind: 'gap'; lines: DiffLine[] };

/** Groups a diff for display: changes with `context` lines around them, and the unchanged runs between folded into gaps. */
export function foldDiff(lines: DiffLine[], context = 3): DiffHunk[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.op === 'same') return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
  });
  const out: DiffHunk[] = [];
  let i = 0;
  while (i < lines.length) {
    const kind = keep[i] ? 'lines' : 'gap';
    const start = i;
    while (i < lines.length && (keep[i] ? 'lines' : 'gap') === kind) i++;
    const run = lines.slice(start, i);
    // A gap of a line or two isn't worth folding.
    if (kind === 'gap' && run.length <= 2 && out.length > 0 && i < lines.length) {
      const prev = out[out.length - 1];
      if (prev.kind === 'lines') {
        prev.lines.push(...run);
        continue;
      }
    }
    const prev = out[out.length - 1];
    if (prev && prev.kind === kind) prev.lines.push(...run);
    else out.push({ kind, lines: run });
  }
  return out;
}
