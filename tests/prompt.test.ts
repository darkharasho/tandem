import { describe, expect, it } from 'vitest';
import { SYSTEM_PROMPT, itemsBlock, planStepPrompt, selectedBlock } from '../electron/services/agent/prompt';
import type { ArrowItem, BoardItem, ShapeItem, StickyItem } from '../shared/types';

const art = { id: 'art_1', title: 'Tip calculator', x: 0, y: 0, w: 400, h: 300 };

const sticky = (id: string, o: Partial<StickyItem> = {}): StickyItem => ({
  id, type: 'sticky', text: 'hi', color: 'yellow', x: 450, y: 0, w: 120, h: 80, by: 'you', createdAt: 't0', updatedAt: 't1', ...o,
});
const shape = (id: string, o: Partial<ShapeItem> = {}): ShapeItem => ({
  id, type: 'shape', shape: 'rect', text: 'Login', color: 'blue', x: 1200, y: 400, w: 100, h: 60, by: 'ai', createdAt: 't0', updatedAt: 't1', ...o,
});
const arrow = (id: string, o: Partial<ArrowItem> = {}): ArrowItem => ({
  id, type: 'arrow', from: { id: 's1' }, to: { id: 'art_1' }, by: 'you', createdAt: 't0', updatedAt: 't1', ...o,
});

describe('itemsBlock', () => {
  it('lists open items compactly and counts done ones', () => {
    const items: BoardItem[] = [
      sticky('s1', { text: 'make the totals bigger', updatedAt: 't5' }),
      shape('b2', { updatedAt: 't4' }),
      arrow('a3', { updatedAt: 't3' }),
      sticky('d1', { done: true }),
      sticky('d2', { done: true }),
      sticky('d3', { done: true }),
    ];
    expect(itemsBlock(items, [art])).toBe(
      [
        '[Items:',
        'sticky s1 (yellow, you, near "Tip calculator"): "make the totals bigger"',
        'shape b2 (rect, ai, at 1200,400): "Login"',
        'arrow a3: s1 → artifact "Tip calculator"',
        '3 done items hidden]',
      ].join('\n'),
    );
  });

  it('is empty with no items', () => {
    expect(itemsBlock([], [art])).toBe('');
  });

  it('never places an item near a done one', () => {
    // s1 sits right beside done d1, and farther (within reach) from the artifact.
    const items = [sticky('s1', { x: 500, y: 0 }), sticky('d1', { x: 650, y: 0, done: true })];
    expect(itemsBlock(items, [art]).split('\n')[1]).toBe('sticky s1 (yellow, you, near "Tip calculator"): "hi"');
    expect(itemsBlock([sticky('s1', { x: 2000, y: 0 }), sticky('d1', { x: 2130, y: 0, done: true })], [art]).split('\n')[1]).toBe('sticky s1 (yellow, you, at 2000,0): "hi"');
  });

  it('prefers the target of an open arrow over the nearest thing', () => {
    const items = [sticky('s1', { x: 450, y: 0 }), shape('b2', { x: 2000, y: 2000 }), arrow('a1', { from: { id: 's1' }, to: { id: 'b2' } })];
    expect(itemsBlock(items, [art]).split('\n')[1]).toBe('sticky s1 (yellow, you, near b2): "hi"');
  });

  it('caps open items and says how many more', () => {
    const items = Array.from({ length: 45 }, (_, i) => sticky(`s${i}`, { x: 5000 + i * 1000, updatedAt: `t${String(i).padStart(2, '0')}` }));
    const lines = itemsBlock(items, []).split('\n');
    expect(lines).toHaveLength(1 + 40 + 1);
    expect(lines[1]).toContain('sticky s44');
    expect(lines[41]).toBe('5 more; list_items shows all]');
  });

  it('shows only the done count when everything is done', () => {
    expect(itemsBlock([sticky('a', { done: true }), arrow('b', { done: true })], [])).toBe('[Items:\n2 done items hidden]');
  });

  it('clips long text to one line', () => {
    const line = itemsBlock([sticky('s1', { text: `first\nsecond ${'x'.repeat(300)}` })], []).split('\n');
    expect(line).toHaveLength(2);
    const text = line[1].slice(line[1].indexOf('"') + 1, line[1].lastIndexOf('"'));
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.startsWith('first second x')).toBe(true);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('planStepPrompt', () => {
  const plan = { id: 'plan-1', title: 'P' };
  it('lists the files and checks a step expects, only when it has them', () => {
    const code = { id: 's1', title: 'Route', files: ['src/a.ts', 'src/b.ts'], checks: ['typecheck'] };
    const plain = { id: 's2', title: 'Notes' };
    const doc = { steps: [code, plain] };
    const run = { state: 'running' as const, steps: {} };
    const p1 = planStepPrompt(plan, doc, run, code, 1);
    expect(p1).toContain('Files it expects to touch: src/a.ts, src/b.ts');
    expect(p1).toContain('Checks that must pass afterwards: typecheck');
    const p2 = planStepPrompt(plan, doc, run, plain, 2);
    expect(p2).not.toMatch(/Files it expects|Checks that must/);
  });
});

describe('selectedBlock', () => {
  const arts = [{ id: 'a1', kind: 'html', title: 'Timer' }];
  it('lists selected things and skips unknown ids', () => {
    const items = [sticky('item-2', { text: 'make it blue' }), shape('item-3'), arrow('item-4')];
    expect(selectedBlock(['a1', 'item-2', 'gone'], arts, items)).toBe(
      '[Selected (the user\'s message is about these): artifact a1 "Timer"; sticky item-2 "make it blue"]\n\n',
    );
    expect(selectedBlock(['item-3', 'item-4'], arts, items)).toBe('[Selected (the user\'s message is about these): shape item-3 "Login"; arrow item-4]\n\n');
    expect(selectedBlock([], arts, items)).toBe('');
    expect(selectedBlock(['gone'], arts, items)).toBe('');
  });
  it('clips long sticky text', () => {
    const text = 'x'.repeat(60);
    expect(selectedBlock(['s'], [], [sticky('s', { text })])).toContain(`"${'x'.repeat(40)}…"`);
  });
  it('asks for tandem links', () => {
    expect(SYSTEM_PROMPT).toContain('(tandem:');
  });
});
