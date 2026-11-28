import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_CSP,
  artifactUrl,
  buildArtifactDocument,
  errorDocument,
  exportDocument,
  parseArtifactUrl,
} from '../electron/services/artifactDocument';

describe('artifact urls', () => {
  const ref = { workspaceId: 'ws-1a2b3c', boardId: 'board-1-abc123', artifactId: 'counter-ff00aa', version: 3 };

  it('round-trips', () => {
    const url = artifactUrl(ref);
    expect(url).toBe('tandem-artifact://doc/ws-1a2b3c/board-1-abc123/counter-ff00aa/v3');
    expect(parseArtifactUrl(url)).toEqual(ref);
  });

  it('rejects malformed urls', () => {
    for (const bad of [
      'https://doc/a/b/c/v1',
      'tandem-artifact://other/a/b/c/v1',
      'tandem-artifact://doc/a/b/v1',
      'tandem-artifact://doc/a/b/c/d/v1',
      'tandem-artifact://doc/a/b/c/v0',
      'tandem-artifact://doc/a/b/c/1',
      'tandem-artifact://doc/a/b/c/v01',
      'not a url',
    ]) {
      expect(parseArtifactUrl(bad), bad).toBeNull();
    }
  });

  it('leaves traversal attempts for the store to reject', () => {
    // URL parsing normalises "..", so a traversal can't even reach the store as a segment.
    expect(parseArtifactUrl('tandem-artifact://doc/../../etc/c/v1')).toBeNull();
    expect(parseArtifactUrl('tandem-artifact://doc/a%2F..%2F/b/c/v1')?.workspaceId).toBe('a/../');
  });
});

describe('buildArtifactDocument', () => {
  const bridgeAt = (doc: string) => doc.indexOf('window.tandem');

  it('wraps fragments in a full document with the bridge first', () => {
    const doc = buildArtifactDocument('<button>hi</button><script>go()</script>');
    expect(doc.startsWith('<!doctype html>')).toBe(true);
    expect(bridgeAt(doc)).toBeGreaterThan(-1);
    expect(bridgeAt(doc)).toBeLessThan(doc.indexOf('go()'));
    expect(doc).toContain('<body><button>hi</button>');
  });

  it('injects right after <head> in full documents, keeping the doctype first', () => {
    const src = '<!DOCTYPE html><html lang="en"><head><title>x</title><script>early()</script></head><body></body></html>';
    const doc = buildArtifactDocument(src);
    expect(doc.startsWith('<!DOCTYPE html><html lang="en"><head><script>')).toBe(true);
    expect(bridgeAt(doc)).toBeLessThan(doc.indexOf('early()'));
  });

  it('adds a head when the document has <html> but no <head>', () => {
    const doc = buildArtifactDocument('<html><body>x</body></html>');
    expect(doc.startsWith('<html><head><script>')).toBe(true);
  });

  it('does not match <header> as <head>', () => {
    const doc = buildArtifactDocument('<header>top</header>');
    expect(doc.startsWith('<!doctype html>')).toBe(true);
  });

  it('never lets the bridge script close early', () => {
    const doc = buildArtifactDocument('x');
    const firstClose = doc.indexOf('</script>');
    expect(firstClose).toBeGreaterThan(bridgeAt(doc));
  });
});

describe('policy', () => {
  it('blocks network, frames, forms and base', () => {
    expect(ARTIFACT_CSP).toContain("default-src 'none'");
    expect(ARTIFACT_CSP).toContain("connect-src 'none'");
    expect(ARTIFACT_CSP).toContain("frame-src 'none'");
    expect(ARTIFACT_CSP).toContain("form-action 'none'");
    expect(ARTIFACT_CSP).toContain("base-uri 'none'");
  });

  it('escapes error messages', () => {
    expect(errorDocument('<img onerror=x>')).toContain('&lt;img onerror=x&gt;');
  });
});

describe('bridge script', () => {
  it('is valid JavaScript', () => {
    const doc = buildArtifactDocument('<p>x</p>');
    const scripts = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const s of scripts) expect(() => new Function(s)).not.toThrow();
  });
});

describe('exportDocument', () => {
  it('exports a full HTML document as is, without the bridge', () => {
    const src = '<!doctype html><html><head></head><body>hi</body></html>';
    expect(exportDocument('html', 'T', src)).toBe(src);
  });
  it('wraps a fragment with a title and the default look', () => {
    const out = exportDocument('html', 'A <b>', '<p>x</p>');
    expect(out).toContain('<title>A &lt;b&gt;</title>');
    expect(out).toContain('<body><p>x</p></body>');
    expect(out).not.toContain('tandem.emit');
  });
  it('puts a native card snapshot in a page', () => {
    const out = exportDocument('markdown', 'Doc', '# Doc', '<div style="color:red">Doc</div>');
    expect(out).toContain('<div class="tandem-export"><div style="color:red">Doc</div></div>');
    expect(out).not.toContain('# Doc');
  });
});
