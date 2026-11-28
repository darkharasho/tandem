import { describe, expect, it } from 'vitest';
import { cleanLayout, parseDiagram } from '../shared/diagram';

const src = (o: unknown) => JSON.stringify(o);

describe('parseDiagram', () => {
  it('parses a full diagram with defaults filled in', () => {
    const r = parseDiagram(
      src({
        direction: 'tb',
        groups: [{ id: 'api', label: 'API', tone: 'blue' }],
        nodes: [
          { id: 'a', label: 'Start', shape: 'pill', tone: 'gold' },
          { id: 'b', label: 'Check', sub: 'schema', icon: 'check', group: 'api' },
        ],
        edges: [{ from: 'a', to: 'b', label: 'go', style: 'dashed' }],
      }),
    );
    expect(r.error).toBeUndefined();
    expect(r.warnings).toEqual([]);
    expect(r.diagram).toEqual({
      direction: 'TB',
      groups: [{ id: 'api', label: 'API', tone: 'blue' }],
      nodes: [
        { id: 'a', label: 'Start', sub: undefined, shape: 'pill', tone: 'gold', icon: undefined, group: undefined },
        { id: 'b', label: 'Check', sub: 'schema', shape: 'card', tone: 'slate', icon: 'check', group: 'api' },
      ],
      edges: [{ from: 'a', to: 'b', label: 'go', style: 'dashed', tone: undefined }],
    });
  });

  it('fails clearly on unusable input', () => {
    expect(parseDiagram('{oops').error).toMatch(/Not valid JSON/);
    expect(parseDiagram('[]').error).toMatch(/object/);
    expect(parseDiagram(src({ nodes: [] })).error).toMatch(/nodes/);
    expect(parseDiagram(src({ nodes: [{ label: 'no id' }] })).error).toMatch(/No valid nodes/);
  });

  it('patches recoverable mistakes and says so', () => {
    const r = parseDiagram(
      src({
        direction: 'sideways',
        nodes: [
          { id: 'a', shape: 'blob', tone: 'neon', group: 'ghost' },
          { id: 'a', label: 'dupe' },
          { id: 'b' },
        ],
        edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'zzz' }, 'junk'],
      }),
    );
    expect(r.diagram?.direction).toBe('LR');
    expect(r.diagram?.nodes).toHaveLength(2);
    expect(r.diagram?.nodes[0]).toMatchObject({ label: 'a', shape: 'card', tone: 'slate', group: undefined });
    expect(r.diagram?.edges).toHaveLength(1);
    expect(r.warnings).toHaveLength(7);
  });

  it('ignores prototype-ish shape names', () => {
    const r = parseDiagram(src({ nodes: [{ id: 'a', shape: 'toString' }] }));
    expect(r.diagram?.nodes[0].shape).toBe('card');
  });
});

describe('cleanLayout', () => {
  it('keeps finite positions for known nodes, rounded', () => {
    expect(
      cleanLayout({ a: { x: 1.6, y: -2.2 }, b: { x: NaN, y: 0 }, c: { x: 5, y: 5 }, d: 'x' }, new Set(['a', 'b', 'd'])),
    ).toEqual({ a: { x: 2, y: -2 } });
    expect(cleanLayout(null)).toEqual({});
  });
});
