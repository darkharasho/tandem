import { describe, expect, it } from 'vitest';
import { anchorLabel, pinPoint } from '../shared/notes';

describe('anchor helpers', () => {
  it('labels spots by their text, else their tag', () => {
    expect(anchorLabel({ textQuote: '  $35.40 ' })).toBe('“$35.40”');
    expect(anchorLabel({ textQuote: 'x'.repeat(50) })).toBe(`“${'x'.repeat(31)}…”`);
    expect(anchorLabel({ tag: 'input' })).toBe('an input element');
    expect(anchorLabel({ tag: 'canvas' })).toBe('a canvas element');
    expect(anchorLabel({})).toBeUndefined();
  });

  it('places the pin where it was clicked inside the box, kept inside the body', () => {
    const loc = { x: 100, y: 50, w: 200, h: 40, how: 'selector' as const };
    expect(pinPoint(loc, { x: 0.5, y: 0.5 }, { w: 500, h: 400 })).toEqual({ x: 200, y: 70, clipped: false });
    expect(pinPoint(loc, undefined, { w: 500, h: 400 })).toEqual({ x: 100, y: 50, clipped: false });
    expect(pinPoint({ ...loc, y: 900 }, { x: 0, y: 0 }, { w: 500, h: 400 })).toEqual({ x: 100, y: 390, clipped: true });
  });
});
