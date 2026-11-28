// Builds the document an HTML artifact runs in, and the policy around it.
//
// Artifacts load from `tandem-artifact://doc/<ws>/<board>/<artifact>/v<n>` into
// an <iframe sandbox="allow-scripts"> (opaque origin: no access to the app, its
// storage or IPC). The protocol handler adds ARTIFACT_CSP as a response header,
// so nothing inside the artifact can loosen it:
//   - inline and eval'd script allowed (it's the artifact's own code)
//   - libraries and styles only from a few well-known CDNs
//   - no fetch/XHR/WebSocket, no nested frames, no form posts, no <base>
//
// A small bridge script is injected first. It talks to the canvas with
// postMessage; the canvas only trusts messages whose `source` is the frame.

export const ARTIFACT_SCHEME = 'tandem-artifact';
const HOST = 'doc';

export const CDN_ALLOWLIST = [
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://cdnjs.cloudflare.com',
  'https://esm.sh',
];

export const ARTIFACT_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' blob: ${CDN_ALLOWLIST.join(' ')}`,
  `style-src 'unsafe-inline' ${CDN_ALLOWLIST.join(' ')} https://fonts.googleapis.com`,
  `font-src data: ${CDN_ALLOWLIST.join(' ')} https://fonts.gstatic.com`,
  'img-src data: blob: https:',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src blob:",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

export interface ArtifactRef {
  workspaceId: string;
  boardId: string;
  artifactId: string;
  version: number;
}

export function artifactUrl(r: ArtifactRef): string {
  const seg = [r.workspaceId, r.boardId, r.artifactId].map(encodeURIComponent).join('/');
  return `${ARTIFACT_SCHEME}://${HOST}/${seg}/v${r.version}`;
}

/** Parses an artifact URL; returns null for anything malformed. Ids are validated again by the store. */
export function parseArtifactUrl(raw: string): ArtifactRef | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== `${ARTIFACT_SCHEME}:` || u.hostname !== HOST) return null;
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (parts.length !== 4) return null;
  const m = /^v([1-9][0-9]{0,8})$/.exec(parts[3]);
  if (!m) return null;
  return { workspaceId: parts[0], boardId: parts[1], artifactId: parts[2], version: Number(m[1]) };
}

// Runs inside the artifact. Kept dependency-free and small; it must not break
// whatever the artifact does, so every hook is defensive.
const BRIDGE = String.raw`(() => {
  const post = (type, data) => { try { parent.postMessage(Object.assign({ __tandem: 1, type }, data), '*'); } catch {} };
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  window.tandem = Object.freeze({ emit: (data) => post('emit', { data: JSON.parse(JSON.stringify(data ?? null)) }) });

  addEventListener('error', (e) => post('error', { message: String(e.message || 'Script error'), line: e.lineno || 0 }));
  addEventListener('unhandledrejection', (e) => post('error', { message: 'Unhandled promise rejection: ' + String(e.reason && e.reason.message || e.reason) }));

  // Content size, so the canvas can offer "fit to content".
  let last = '';
  const report = () => {
    const d = document.documentElement, b = document.body;
    const w = Math.max(d.scrollWidth, b ? b.scrollWidth : 0), h = Math.max(d.scrollHeight, b ? b.scrollHeight : 0);
    const key = w + 'x' + h;
    if (key !== last) { last = key; post('size', { w, h }); }
  };
  addEventListener('load', report);
  if (typeof ResizeObserver === 'function') new ResizeObserver(report).observe(document.documentElement);

  // Clicking inside an artifact selects its card.
  addEventListener('pointerdown', () => post('focus', {}), true);

  // The wheel zooms the canvas, unless the artifact has something to scroll
  // under the cursor (ctrl/cmd always zooms). Shift+wheel pans the canvas.
  const scrolls = (n) => {
    for (; n && n.nodeType === 1; n = n.parentElement) {
      const st = getComputedStyle(n);
      const root = n === document.scrollingElement || n === document.body;
      const oy = root || /auto|scroll/.test(st.overflowY), ox = root || /auto|scroll/.test(st.overflowX);
      if ((oy && n.scrollHeight > n.clientHeight + 1) || (ox && n.scrollWidth > n.clientWidth + 1)) return true;
    }
    return false;
  };
  addEventListener('wheel', (e) => {
    const force = e.ctrlKey || e.metaKey;
    if (!force && !e.shiftKey && scrolls(e.target)) return;
    e.preventDefault();
    post('wheel', { deltaX: e.deltaX, deltaY: e.deltaY, x: e.clientX, y: e.clientY, pan: e.shiftKey && !force });
  }, { passive: false, capture: true });

  // Pick mode: hover highlights an element, click reports where it is.
  let picking = false, hl = null, target = null;
  const cssPath = (el) => {
    if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) return '#' + CSS.escape(el.id);
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      if (n.id && document.querySelectorAll('#' + CSS.escape(n.id)).length === 1) { parts.unshift('#' + CSS.escape(n.id)); break; }
      let i = 1;
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === n.tagName) i++;
      parts.unshift(n.tagName.toLowerCase() + ':nth-of-type(' + i + ')');
    }
    return parts.join(' > ');
  };
  const move = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === hl) return;
    target = el;
    const r = el.getBoundingClientRect();
    Object.assign(hl.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  };
  const click = (e) => {
    e.preventDefault(); e.stopPropagation();
    target = document.elementFromPoint(e.clientX, e.clientY) || target;
    if (!target || target === document.documentElement) target = document.body;
    if (!target) return;
    const r = target.getBoundingClientRect();
    const frac = (v, len) => len > 0 ? Math.min(1, Math.max(0, v / len)) : 0;
    post('picked', { anchor: {
      selector: cssPath(target),
      textQuote: norm(target.innerText || target.textContent).slice(0, 200),
      rect: { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height },
      at: { x: frac(e.clientX - r.left, r.width), y: frac(e.clientY - r.top, r.height) },
      point: { x: e.clientX, y: e.clientY },
      tag: target.tagName.toLowerCase(),
    } });
    setPick(false);
  };
  // Swallow the press too, so buttons and inputs don't react to a pick.
  const swallow = (e) => { e.preventDefault(); e.stopPropagation(); };
  const key = (e) => { if (e.key === 'Escape') { setPick(false); post('pick-cancel', {}); } };
  const setPick = (on) => {
    if (on === picking) return;
    picking = on;
    if (on) {
      hl = document.createElement('div');
      hl.setAttribute('data-tandem-highlight', '');
      Object.assign(hl.style, { position: 'fixed', pointerEvents: 'none', zIndex: 2147483647, outline: '2px solid #d4a017', background: 'rgba(212,160,23,.12)', borderRadius: '3px', transition: 'all .06s' });
      document.documentElement.appendChild(hl);
      addEventListener('mousemove', move, true); addEventListener('click', click, true); addEventListener('keydown', key, true);
      addEventListener('pointerdown', swallow, true); addEventListener('mousedown', swallow, true);
      document.documentElement.style.cursor = 'crosshair';
    } else {
      hl && hl.remove(); hl = null; target = null;
      removeEventListener('mousemove', move, true); removeEventListener('click', click, true); removeEventListener('keydown', key, true);
      removeEventListener('pointerdown', swallow, true); removeEventListener('mousedown', swallow, true);
      document.documentElement.style.cursor = '';
    }
  };
  // Anchored notes: find each note's element again (it may have moved, or the
  // artifact may have been rewritten) and report its box. Clues in order:
  // selector whose text still matches → the quoted text anywhere → the selector
  // anyway → the original rect.
  let anchors = [], lastLocated = '', locateTimer = 0;
  const textOf = (el) => norm(el.textContent);
  const findText = (q) => {
    if (!q || !document.body) return null;
    let best = null, bestLen = Infinity;
    for (const el of document.body.querySelectorAll('*')) {
      if (el.hasAttribute('data-tandem-highlight') || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
      const t = textOf(el);
      if (t.length < bestLen && t.includes(q)) { best = el; bestLen = t.length; }
    }
    return best;
  };
  const locateOne = (a) => {
    const q = norm(a.textQuote).slice(0, 80);
    let el = null, how = 'rect';
    if (a.selector) { try { el = document.querySelector(a.selector); } catch {} }
    if (el && (!q || textOf(el).includes(q))) how = 'selector';
    else {
      const byText = q ? findText(q) : null;
      if (byText) { el = byText; how = 'text'; }
      else if (el) how = 'selector';
    }
    if (el) { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, how }; }
    if (a.rect) return { x: a.rect.x - scrollX, y: a.rect.y - scrollY, w: a.rect.w, h: a.rect.h, how: 'rect' };
    return null;
  };
  const locate = () => {
    locateTimer = 0;
    const points = {};
    for (const a of anchors) { try { points[a.id] = locateOne(a); } catch { points[a.id] = null; } }
    const key = JSON.stringify(points);
    if (key === lastLocated) return;
    lastLocated = key;
    post('located', { points });
  };
  // Throttled: busy artifacts (timers, animations) mutate constantly.
  const scheduleLocate = () => { if (anchors.length && !locateTimer) locateTimer = setTimeout(locate, 80); };
  addEventListener('scroll', scheduleLocate, true);
  addEventListener('resize', scheduleLocate);
  addEventListener('load', scheduleLocate);
  try { new MutationObserver(scheduleLocate).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true }); } catch {}

  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || e.data.__tandem !== 1) return;
    if (e.data.type === 'pick') setPick(!!e.data.on);
    else if (e.data.type === 'anchors') {
      anchors = Array.isArray(e.data.list) ? e.data.list.slice(0, 500) : [];
      lastLocated = '';
      if (locateTimer) { clearTimeout(locateTimer); locateTimer = 0; }
      locate();
    }
  });
  post('ready', {});
})();`;

/** Default look for fragments (full documents bring their own). Matches the app's card surface. */
const FRAGMENT_STYLE = `html{color-scheme:dark}body{margin:0;padding:16px;font:14px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;background:#1d222a;color:#c9d0da}`;

function escapeScriptClose(js: string): string {
  return js.replace(/<\/script/gi, '<\\/script');
}

/** Wraps artifact source into a full document with the bridge injected before any artifact code. */
export function buildArtifactDocument(source: string): string {
  const bridge = `<script>${escapeScriptClose(BRIDGE)}</script>`;
  const head = /<head(\s[^>]*)?>/i.exec(source);
  if (head) {
    const at = head.index + head[0].length;
    return source.slice(0, at) + bridge + source.slice(at);
  }
  const html = /<html(\s[^>]*)?>/i.exec(source);
  if (html) {
    const at = html.index + html[0].length;
    return source.slice(0, at) + `<head>${bridge}</head>` + source.slice(at);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${bridge}<style>${FRAGMENT_STYLE}</style></head><body>${source}</body></html>`;
}

/** Shown in place of an artifact that can't be loaded. */
export function errorDocument(message: string): string {
  const safe = message.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  return `<!doctype html><meta charset="utf-8"><style>${FRAGMENT_STYLE}body{color:#d45c3c}</style><p>${safe}</p>`;
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * A standalone file for an exported artifact: no bridge, no canvas. HTML
 * artifacts are their own source (fragments get the card's default look);
 * native cards arrive as `snapshot`, their rendered body with styles inlined.
 */
export function exportDocument(kind: string, title: string, source: string, snapshot?: string): string {
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>`;
  if (kind === 'html') {
    if (/<html[\s>]/i.test(source) || /^\s*<!doctype/i.test(source)) return source;
    return `<!doctype html><html><head>${head}<style>${FRAGMENT_STYLE}</style></head><body>${source}</body></html>\n`;
  }
  const page = `html{color-scheme:dark}body{margin:0;min-height:100vh;display:flex;justify-content:safe center;align-items:flex-start;background:#161a20;padding:32px;box-sizing:border-box}.tandem-export{flex:none;border-radius:10px;overflow:hidden;box-shadow:0 8px 30px rgba(0,0,0,.35)}` +
    // The same starting point the app's styles assume (snapshot.ts leaves out values equal to it).
    `.tandem-export *{margin:0;padding:0;box-sizing:border-box;border:0 solid}.tandem-export :is(ul,ol){list-style:none}.tandem-export :is(h1,h2,h3,h4,h5,h6){font-size:inherit;font-weight:inherit}.tandem-export a{color:inherit;text-decoration:inherit}.tandem-export button{background:none;font:inherit;color:inherit}`;
  return `<!doctype html><html><head>${head}<style>${page}</style></head><body><div class="tandem-export">${snapshot ?? ''}</div></body></html>\n`;
}
