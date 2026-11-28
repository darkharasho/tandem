import { describe, expect, it } from 'vitest';
import { diffStats, foldDiff, lineDiff } from '../shared/diff';

const ops = (a: string, b: string) => lineDiff(a, b).map((l) => `${l.op[0]}${l.text}`);

describe('lineDiff', () => {
  it('marks additions, removals and kept lines', () => {
    expect(ops('a\nb\nc', 'a\nx\nc\nd')).toEqual(['sa', 'db', 'ax', 'sc', 'ad']);
  });
  it('numbers lines on each side', () => {
    const d = lineDiff('a\nb', 'z\na\nb');
    expect(d[0]).toMatchObject({ op: 'add', text: 'z', b: 1 });
    expect(d[1]).toMatchObject({ op: 'same', a: 1, b: 2 });
  });
  it('handles empty sides and trailing newlines', () => {
    expect(ops('', 'a\n')).toEqual(['aa']);
    expect(ops('a\n', '')).toEqual(['da']);
    expect(ops('a\n', 'a')).toEqual(['sa']);
  });
  it('counts changes', () => {
    expect(diffStats(lineDiff('a\nb\nc', 'a\nc\nd\ne'))).toEqual({ added: 2, removed: 1 });
  });
});

describe('foldDiff', () => {
  it('folds long unchanged runs, keeping context round changes', () => {
    const a = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
    const b = a.replace('l10', 'L10');
    const h = foldDiff(lineDiff(a, b), 2);
    expect(h.map((x) => [x.kind, x.lines.length])).toEqual([
      ['gap', 8],
      ['lines', 6],
      ['gap', 7],
    ]);
  });
  it('does not fold a gap of one or two lines between changes', () => {
    const h = foldDiff(lineDiff('a\nb\nc\nd\ne\nf\ng\nh\ni', 'A\nb\nc\nd\ne\nf\ng\nh\nI'), 3);
    expect(h).toHaveLength(1);
  });
});
