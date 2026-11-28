import { beforeEach, describe, expect, it } from 'vitest';
import { isPanning, spacePans, toolForKey, tools } from '../src/lib/toolStore';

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

describe('spacePans', () => {
  const space = key(' ');
  it('pans from the canvas and plain elements', () => {
    expect(spacePans(space, { tagName: 'DIV' })).toBe(true);
    expect(spacePans(space, null)).toBe(true);
  });
  it('leaves Space to interactive controls, the rail and text fields', () => {
    expect(spacePans(space, { tagName: 'BUTTON' })).toBe(false);
    expect(spacePans(space, { tagName: 'SELECT' })).toBe(false);
    expect(spacePans(space, { tagName: 'TEXTAREA' })).toBe(false);
    expect(spacePans(space, { tagName: 'DIV', role: 'menuitem' })).toBe(false);
    expect(spacePans(space, { tagName: 'A', href: true })).toBe(false);
    expect(spacePans(space, { tagName: 'DIV', inRail: true })).toBe(false);
    expect(spacePans(space, { tagName: 'DIV', isContentEditable: true })).toBe(false);
  });
  it('ignores modified Space and other keys', () => {
    expect(spacePans(key(' ', { ctrlKey: true }), { tagName: 'DIV' })).toBe(false);
    expect(spacePans(key(' ', { altKey: true }), { tagName: 'DIV' })).toBe(false);
    expect(spacePans(key('a'), { tagName: 'DIV' })).toBe(false);
  });
});
