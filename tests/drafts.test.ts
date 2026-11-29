import { describe, expect, it } from 'vitest';
import { StreamedInput } from '../electron/services/agent/drafts';

describe('StreamedInput', () => {
  it('decodes a string field as it streams', () => {
    const s = new StreamedInput();
    s.feed('{"kind":"html","title":"Ti');
    expect(s.field('kind')).toBe('html');
    expect(s.field('title')).toBeUndefined();
    expect(s.partial('title')).toBe('Ti');
    s.feed('mer","source":"<p>');
    expect(s.field('title')).toBe('Timer');
    expect(s.partial('source')).toBe('<p>');
  });

  it('holds back a split escape', () => {
    const s = new StreamedInput();
    s.feed('{"source":"a\\');
    expect(s.partial('source')).toBe('a');
    s.feed('n\\u00');
    expect(s.partial('source')).toBe('a\n');
    s.feed('e9\\"b"}');
    expect(s.partial('source')).toBe('a\né"b');
  });

  it('matches JSON.parse for the whole stream', () => {
    const source = 'He said "hi"\n\tthen \\ left — naïve 🎉 <b>"x"</b>\r\n' + 'z'.repeat(50);
    const json = JSON.stringify({ title: 'x', source });
    const s = new StreamedInput();
    let last = '';
    for (let i = 0; i < json.length; i += 7) {
      s.feed(json.slice(i, i + 7));
      const p = s.partial('source');
      expect(source.startsWith(p)).toBe(true);
      expect(p.length).toBeGreaterThanOrEqual(last.length);
      last = p;
    }
    expect(s.partial('source')).toBe(source);
  });

  it('reads numbers once complete', () => {
    const s = new StreamedInput();
    s.feed('{"width":64');
    expect(s.number('width')).toBeUndefined();
    s.feed('0,');
    expect(s.number('width')).toBe(640);
  });

  it('has() sees a key before its value', () => {
    const s = new StreamedInput();
    s.feed('{"kind":"html","source":');
    expect(s.has('source')).toBe(true);
    expect(s.partial('source')).toBe('');
    expect(s.raw).toBe('{"kind":"html","source":');
  });
});
