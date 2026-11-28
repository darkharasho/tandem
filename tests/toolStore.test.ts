import { beforeEach, describe, expect, it } from 'vitest';
import { isPanning, toolForKey, tools } from '../src/lib/toolStore';

const key = (k: string, mod: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...mod,
});

describe('toolForKey', () => {
  it('maps each letter, case-insensitively', () => {
    expect(toolForKey(key('v'), false)).toBe('select');
    expect(toolForKey(key('h'), false)).toBe('hand');
    expect(toolForKey(key('s'), false)).toBe('sticky');
    expect(toolForKey(key('r'), false)).toBe('shape');
    expect(toolForKey(key('a'), false)).toBe('arrow');
    expect(toolForKey(key('S'), false)).toBe('sticky');
  });
  it('ignores modifiers, editing and other keys', () => {
    expect(toolForKey(key('s', { ctrlKey: true }), false)).toBeNull();
    expect(toolForKey(key('s', { metaKey: true }), false)).toBeNull();
    expect(toolForKey(key('s', { altKey: true }), false)).toBeNull();
    expect(toolForKey(key('s'), true)).toBeNull();
    expect(toolForKey(key('n'), false)).toBeNull();
  });
});

describe('tools store', () => {
  beforeEach(() => {
    tools.set('select');
    tools.setSpace(false);
    tools.setShape('rect');
  });
  it('switches tools and remembers the shape', () => {
    tools.set('sticky');
    expect(tools.get().tool).toBe('sticky');
    tools.set('select');
    expect(tools.get().tool).toBe('select');
    tools.setShape('diamond');
    expect(tools.get().shape).toBe('diamond');
  });
  it('Space makes the select tool pan', () => {
    expect(isPanning(tools.get())).toBe(false);
    tools.setSpace(true);
    expect(isPanning(tools.get())).toBe(true);
    tools.setSpace(false);
    tools.set('hand');
    expect(isPanning(tools.get())).toBe(true);
  });
});
