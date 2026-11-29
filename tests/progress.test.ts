import { describe, expect, it } from 'vitest';
import { partialField, toolLabel, toolTarget } from '../electron/services/agent/progress';
import { StreamedInput } from '../electron/services/agent/drafts';

describe('partialField', () => {
  it('reads a string field once it has fully arrived', () => {
    expect(partialField('{"kind":"html","title":"Pomo', 'title')).toBeUndefined();
    expect(partialField('{"kind":"html","title":"Pomo \\"timer\\"","source":"<div', 'title')).toBe('Pomo "timer"');
  });
});

describe('toolLabel', () => {
  it('names what is being built, and its size once it is large', () => {
    expect(toolLabel('mcp__canvas__create_artifact', '')).toBe('Building an artifact');
    const input = `{"title":"Timer","source":"${'x'.repeat(4200)}`;
    expect(toolLabel('mcp__canvas__create_artifact', input)).toBe('Building “Timer” · 4.2k chars');
  });

  it('labels project tools by file', () => {
    expect(toolLabel('Edit', '{"file_path":"/p/src/app.ts","old_string":"a"')).toBe('Editing app.ts');
    expect(toolLabel('Bash', '{"command":"ls')).toBe('Preparing a command');
    expect(toolLabel('mystery', '')).toBe('Working');
  });
});

describe('toolTarget', () => {
  const input = (json: string) => {
    const s = new StreamedInput();
    s.feed(json);
    return s;
  };
  it('points at the card or item a tool works on', () => {
    expect(toolTarget('mcp__canvas__read_artifact', input('{"id":"a1"}'))).toEqual({ id: 'a1' });
    expect(toolTarget('mcp__canvas__read_artifact', input('{"id":"a'))).toBeUndefined();
    expect(toolTarget('mcp__canvas__mark_item_done', input('{"id":"item-1","resolution":"x"}'))).toEqual({ id: 'item-1' });
  });
  it('points where a sticky will land', () => {
    expect(toolTarget('mcp__canvas__add_sticky', input('{"text":"x","near":"i2"}'))).toEqual({ id: 'i2' });
    expect(toolTarget('mcp__canvas__add_sticky', input('{"x":10,"y":20}'))).toEqual({ point: { x: 10, y: 20 } });
  });
  it('points at the draft a new card is written in', () => {
    expect(toolTarget('mcp__canvas__create_artifact', input(''), 't1')).toEqual({ draftId: 't1' });
    expect(toolTarget('Bash', input('{"command":"ls"}'), 't1')).toBeUndefined();
  });
});
