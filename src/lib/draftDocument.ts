// The preview document for a draft HTML card while the AI is still writing
// it. It runs in an iframe with sandbox="" (no scripts), and its CSP blocks
// every load, so a half-written page can't reach the network either.

export const DRAFT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

const META = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${DRAFT_CSP}">`;
/** Matches the card surface artifacts get by default. */
const STYLE = `<style>html{color-scheme:dark}body{margin:0;padding:16px;font:14px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;background:#1d222a;color:#c9d0da}</style>`;

/** Partial artifact source as a document safe to show in the draft preview. */
export function draftDocument(source: string): string {
  const head = /<head(\s[^>]*)?>/i.exec(source);
  if (head) {
    const at = head.index + head[0].length;
    return source.slice(0, at) + META + source.slice(at);
  }
  const html = /<html(\s[^>]*)?>/i.exec(source);
  if (html) {
    const at = html.index + html[0].length;
    return source.slice(0, at) + `<head>${META}</head>` + source.slice(at);
  }
  return `<!doctype html><html><head>${META}${STYLE}</head><body>${source}</body></html>`;
}
