// Freezes a native card's rendered body into standalone HTML for export: a
// clone with the styles that matter inlined, since the file won't have the
// app's stylesheet. The export page starts from a preflight-like reset (see
// exportDocument), so values equal to the reset are left out.

/** Inherited properties: written only where they differ from the parent. */
const INHERITED = [
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-transform',
  'white-space',
  'word-break',
  'overflow-wrap',
  'font-variant-numeric',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'text-anchor',
  'dominant-baseline',
  'visibility',
  'cursor',
];

/** Everything else: written unless it's the reset's value. */
const OWN: Record<string, string[]> = {
  display: ['inline'],
  position: ['static'],
  top: ['auto'],
  left: ['auto'],
  right: ['auto'],
  bottom: ['auto'],
  'background-color': ['rgba(0, 0, 0, 0)', 'transparent'],
  'background-image': ['none'],
  'margin-top': ['0px'],
  'margin-right': ['0px'],
  'margin-bottom': ['0px'],
  'margin-left': ['0px'],
  'padding-top': ['0px'],
  'padding-right': ['0px'],
  'padding-bottom': ['0px'],
  'padding-left': ['0px'],
  'border-top-width': ['0px'],
  'border-right-width': ['0px'],
  'border-bottom-width': ['0px'],
  'border-left-width': ['0px'],
  'border-top-style': ['none', 'solid'],
  'border-right-style': ['none', 'solid'],
  'border-bottom-style': ['none', 'solid'],
  'border-left-style': ['none', 'solid'],
  'border-top-color': [],
  'border-right-color': [],
  'border-bottom-color': [],
  'border-left-color': [],
  'border-top-left-radius': ['0px'],
  'border-top-right-radius': ['0px'],
  'border-bottom-left-radius': ['0px'],
  'border-bottom-right-radius': ['0px'],
  'border-collapse': ['separate'],
  'box-shadow': ['none'],
  opacity: ['1'],
  'flex-direction': ['row'],
  'flex-wrap': ['nowrap'],
  'flex-grow': ['0'],
  'flex-shrink': ['1'],
  'align-items': ['normal'],
  'justify-content': ['normal'],
  gap: ['normal'],
  'row-gap': ['normal'],
  'column-gap': ['normal'],
  'grid-template-columns': ['none'],
  'list-style-type': [],
  'list-style-position': ['outside'],
  'text-decoration-line': ['none'],
  'vertical-align': ['baseline'],
  transform: ['none'],
  'max-width': ['none'],
  'min-width': ['0px', 'auto'],
};

/** Elements whose size is part of how they look. */
const SIZED = new Set(['svg', 'img', 'canvas', 'video', 'col', 'td', 'th', 'hr']);

export function snapshotBody(body: HTMLElement): string {
  const clone = body.cloneNode(true) as HTMLElement;
  const src: Element[] = [body, ...body.querySelectorAll('*')];
  const dst: Element[] = [clone, ...clone.querySelectorAll('*')];
  const styles = new Map<Element, CSSStyleDeclaration>();
  const cs = (el: Element) => {
    let s = styles.get(el);
    if (!s) styles.set(el, (s = getComputedStyle(el)));
    return s;
  };

  const drop: Element[] = [];
  src.forEach((el, i) => {
    const out = dst[i] as HTMLElement | SVGElement;
    if (el.matches('[data-export-skip], [data-export-skip] *')) {
      if (el.matches('[data-export-skip]')) drop.push(out);
      return;
    }
    const s = cs(el);
    const parent = el === body ? null : el.parentElement && cs(el.parentElement);
    const decl: string[] = [];
    for (const prop of INHERITED) {
      const v = s.getPropertyValue(prop);
      if (v && (!parent || parent.getPropertyValue(prop) !== v)) decl.push(`${prop}:${v}`);
    }
    for (const [prop, skip] of Object.entries(OWN)) {
      const v = s.getPropertyValue(prop);
      if (!v || skip.includes(v)) continue;
      // Border colours only matter where there's a border.
      if (prop.endsWith('-color') && prop.startsWith('border-') && s.getPropertyValue(prop.replace('-color', '-width')) === '0px') continue;
      decl.push(`${prop}:${v}`);
    }
    const tag = el.tagName.toLowerCase();
    // Media, and boxes with no text (icons, bars, swatches), are sized by styles the file won't have.
    if (SIZED.has(tag) || (el !== body && !el.textContent?.trim() && s.display !== 'inline')) decl.push(`width:${s.width}`, `height:${s.height}`);
    // Scroll boxes open up so the whole content is in the file.
    if (/(auto|scroll)/.test(s.overflowY) || /(auto|scroll)/.test(s.overflowX)) decl.push('overflow:visible', 'height:auto');
    else if (s.overflow === 'hidden' && el !== body) decl.push('overflow:hidden');
    out.setAttribute('style', decl.join(';'));
    out.removeAttribute('class');
    for (const a of [...out.attributes]) if (a.name.startsWith('on') || a.name.startsWith('data-')) out.removeAttribute(a.name);
    if (out instanceof HTMLInputElement || out instanceof HTMLButtonElement) out.setAttribute('disabled', '');
  });
  for (const el of drop) el.remove();

  // The card's surface colour lives on an ancestor.
  let bg = 'transparent';
  for (let n: Element | null = body; n; n = n.parentElement) {
    const c = getComputedStyle(n).backgroundColor;
    if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') {
      bg = c;
      break;
    }
  }
  clone.style.width = `${body.clientWidth}px`;
  clone.style.background = bg;
  clone.style.position = 'relative';
  return clone.outerHTML;
}
