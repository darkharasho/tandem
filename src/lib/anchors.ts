// Anchors for notes on native cards (diagram, markdown, mermaid), which render
// in the app's own DOM. HTML artifacts do the same work inside their sandbox
// (see the bridge in artifactDocument.ts); keep the two in step.

import type { LocatedAnchor, NoteAnchor } from '../../shared/types';
import { anchorLabel } from '../../shared/notes';

export { anchorLabel, pinPoint } from '../../shared/notes';

const norm = (s: string | null | undefined) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** Elements worth pinning to in rendered Markdown / Mermaid, nearest first. */
const BLOCKS = 'li,p,h1,h2,h3,h4,h5,h6,td,th,pre,blockquote,img,table,g.node,g.cluster,g.actor,.actor,.messageText,.note,text';

/** nth-of-type path from `root` down to `el`. */
function pathWithin(root: Element, el: Element): string {
  const parts: string[] = [];
  for (let n: Element | null = el; n && n !== root; n = n.parentElement) {
    let i = 1;
    for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === n.tagName) i++;
    parts.unshift(`${n.tagName.toLowerCase()}:nth-of-type(${i})`);
  }
  return parts.join(' > ');
}

export interface HostPick {
  anchor: NoteAnchor;
  /** The click, in body coordinates (for the composer). */
  point: { x: number; y: number };
  /** The picked element's box, in body coordinates (for the hover highlight). */
  box: { x: number; y: number; w: number; h: number };
}

/** What a click at a client point inside `body` would pin to. */
export function pickInBody(body: HTMLElement, target: Element | null, clientX: number, clientY: number, zoom: number): HostPick | null {
  if (!target || !body.contains(target)) return null;
  const b = body.getBoundingClientRect();
  const point = { x: (clientX - b.left) / zoom, y: (clientY - b.top) / zoom };
  const boxOf = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: (r.left - b.left) / zoom, y: (r.top - b.top) / zoom, w: r.width / zoom, h: r.height / zoom };
  };
  const frac = (v: number, len: number) => (len > 0 ? Math.min(1, Math.max(0, v / len)) : 0);

  const node = target.closest('[data-node-id]');
  if (node && body.contains(node)) {
    const box = boxOf(node);
    const label = norm(node.getAttribute('data-node-label') ?? node.textContent);
    return {
      anchor: {
        nodeId: node.getAttribute('data-node-id') ?? undefined,
        textQuote: label.slice(0, 200) || undefined,
        label: label ? `the “${label.slice(0, 40)}” node` : undefined,
        at: { x: frac(point.x - box.x, box.w), y: frac(point.y - box.y, box.h) },
      },
      point,
      box,
    };
  }

  const block = target.closest(BLOCKS);
  const el = block && body.contains(block) ? block : target;
  if (el === body) {
    return { anchor: { rect: { x: point.x, y: point.y + body.scrollTop, w: 0, h: 0 } }, point, box: { ...point, w: 0, h: 0 } };
  }
  const box = boxOf(el);
  const scroller = body.querySelector('[data-canvas-scroll]') ?? body;
  const quote = norm(el.textContent).slice(0, 200);
  const anchor: NoteAnchor = {
    selector: pathWithin(body, el),
    textQuote: quote || undefined,
    rect: { x: box.x + scroller.scrollLeft, y: box.y + scroller.scrollTop, w: box.w, h: box.h },
    at: { x: frac(point.x - box.x, box.w), y: frac(point.y - box.y, box.h) },
  };
  anchor.label = anchorLabel({ ...anchor, tag: el.tagName.toLowerCase() });
  return { anchor, point, box };
}

/** Finds a note's spot again in a native card body. Same clue order as the bridge. */
export function locateInBody(body: HTMLElement, a: NoteAnchor, zoom: number): LocatedAnchor | null {
  const b = body.getBoundingClientRect();
  const boxOf = (el: Element, how: LocatedAnchor['how']): LocatedAnchor => {
    const r = el.getBoundingClientRect();
    return { x: (r.left - b.left) / zoom, y: (r.top - b.top) / zoom, w: r.width / zoom, h: r.height / zoom, how };
  };
  if (a.nodeId) {
    const node = body.querySelector(`[data-node-id="${CSS.escape(a.nodeId)}"]`);
    if (node) return boxOf(node, 'node');
  }
  const q = norm(a.textQuote).slice(0, 80);
  let el: Element | null = null;
  if (a.selector && !a.nodeId) {
    try {
      el = body.querySelector(`:scope > ${a.selector}`);
    } catch {
      el = null;
    }
  }
  if (el && (!q || norm(el.textContent).includes(q))) return boxOf(el, 'selector');
  if (q) {
    let best: Element | null = null;
    let bestLen = Infinity;
    for (const n of body.querySelectorAll('*')) {
      const t = norm(n.textContent);
      if (t.length < bestLen && t.includes(q)) {
        best = n;
        bestLen = t.length;
      }
    }
    if (best) return boxOf(best, 'text');
  }
  if (el) return boxOf(el, 'selector');
  if (a.rect) {
    const scroller = body.querySelector('[data-canvas-scroll]') ?? body;
    return { x: a.rect.x - scroller.scrollLeft, y: a.rect.y - scroller.scrollTop, w: a.rect.w, h: a.rect.h, how: 'rect' };
  }
  return null;
}
