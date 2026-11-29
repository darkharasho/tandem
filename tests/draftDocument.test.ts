import { describe, expect, it } from 'vitest';
import { DRAFT_CSP, draftDocument } from '../src/lib/draftDocument';

describe('draftDocument', () => {
  it('wraps a fragment with the card look and a no-network CSP', () => {
    const d = draftDocument('<p>hi</p>');
    expect(d).toContain(`<meta http-equiv="Content-Security-Policy" content="${DRAFT_CSP}">`);
    expect(d).toContain('<body><p>hi</p></body>');
    expect(DRAFT_CSP).toContain("default-src 'none'");
  });
  it('puts the CSP first in a full document', () => {
    const d = draftDocument('<!doctype html><html><head><title>x</title></head><body>b');
    expect(d.indexOf('Content-Security-Policy')).toBeLessThan(d.indexOf('<title>'));
    const bare = draftDocument('<html lang="en"><body>b');
    expect(bare.indexOf('Content-Security-Policy')).toBeLessThan(bare.indexOf('<body>'));
  });
});
