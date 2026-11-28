import type { ArtifactKind } from '../../shared/types';

export interface Sample {
  kind: ArtifactKind;
  label: string;
  title: string;
  size: { w: number; h: number };
  source: string;
}

// Starter artifacts for the Insert menu. Until the agent is connected these
// are how things get onto a board; afterwards they stay as quick scaffolds.
export const SAMPLES: Sample[] = [
  {
    kind: 'html',
    label: 'Interactive widget',
    title: 'Palette mixer',
    size: { w: 420, h: 360 },
    source: `<style>
  body { display: grid; gap: 14px; }
  .swatch { height: 96px; border-radius: 10px; transition: background .15s; box-shadow: inset 0 0 0 1px #ffffff14; }
  label { display: grid; grid-template-columns: 44px 1fr 36px; align-items: center; gap: 10px; font-size: 12px; color: #98a4b5; }
  input[type=range] { accent-color: #d4a017; }
  output { font: 12px ui-monospace, monospace; text-align: right; }
  .hex { font: 600 15px ui-monospace, monospace; letter-spacing: .04em; }
  button { justify-self: start; background: #d4a017; color: #181c23; border: 0; border-radius: 6px; padding: 6px 12px; font-weight: 600; cursor: pointer; }
</style>
<div class="swatch" id="swatch"></div>
<div class="hex" id="hex"></div>
<label>Hue <input type="range" id="h" min="0" max="360" value="212"><output id="ho"></output></label>
<label>Sat <input type="range" id="s" min="0" max="100" value="22"><output id="so"></output></label>
<label>Light <input type="range" id="l" min="0" max="100" value="18"><output id="lo"></output></label>
<button id="send">Send to canvas</button>
<script>
  const $ = (id) => document.getElementById(id);
  const hex = (h, s, l) => {
    s /= 100; l /= 100;
    const f = (n) => { const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); };
    return '#' + f(0) + f(8) + f(4);
  };
  const update = () => {
    const [h, s, l] = ['h', 's', 'l'].map((k) => +$(k).value);
    $('ho').value = h; $('so').value = s; $('lo').value = l;
    $('swatch').style.background = $('hex').textContent = hex(h, s, l);
  };
  ['h', 's', 'l'].forEach((k) => $(k).addEventListener('input', update));
  $('send').onclick = () => tandem.emit({ color: $('hex').textContent });
  update();
</script>`,
  },
  {
    kind: 'markdown',
    label: 'Markdown note',
    title: 'Notes',
    size: { w: 380, h: 320 },
    source: `# Landing page ideas

A quick brief to react to.

- **Audience:** solo builders who think visually
- **Tone:** calm, confident, a little playful
- **Must have:** live demo above the fold

| Section | Status |
| --- | --- |
| Hero | drafting |
| Pricing | todo |

> Pin a note on anything you want changed.

- [x] Outline
- [ ] First pass at copy
`,
  },
  {
    kind: 'diagram',
    label: 'Workflow diagram',
    title: 'Sign-up flow',
    size: { w: 900, h: 470 },
    source: JSON.stringify(
      {
        direction: 'LR',
        groups: [{ id: 'api', label: 'API', tone: 'blue' }],
        nodes: [
          { id: 'visitor', label: 'Visitor', shape: 'person', tone: 'slate' },
          { id: 'signup', label: 'Sign up', shape: 'pill', tone: 'gold' },
          { id: 'validate', label: 'Validate form', sub: 'zod schema', icon: 'check', tone: 'blue', group: 'api' },
          { id: 'valid', label: 'Valid?', shape: 'diamond', tone: 'violet', group: 'api' },
          { id: 'create', label: 'Create account', sub: 'auth service', shape: 'hexagon', icon: 'settings', tone: 'green' },
          { id: 'users', label: 'users', shape: 'cylinder', tone: 'green' },
          { id: 'welcome', label: 'Welcome email', icon: 'mail', shape: 'stack', tone: 'teal' },
          { id: 'errors', label: 'Show errors', sub: 'inline, per field', shape: 'document', tone: 'red' },
          { id: 'idea', label: 'Rate-limit sign ups?', shape: 'note', tone: 'gold' },
        ],
        edges: [
          { from: 'visitor', to: 'signup' },
          { from: 'signup', to: 'validate' },
          { from: 'validate', to: 'valid' },
          { from: 'valid', to: 'create', label: 'yes' },
          { from: 'valid', to: 'errors', label: 'no' },
          { from: 'create', to: 'users' },
          { from: 'create', to: 'welcome', style: 'dashed' },
          { from: 'errors', to: 'signup', label: 'fix & retry', style: 'dashed' },
        ],
      },
      null,
      2,
    ),
  },
  {
    kind: 'mermaid',
    label: 'Sequence diagram (Mermaid)',
    title: 'Sign-in sequence',
    size: { w: 520, h: 380 },
    source: `sequenceDiagram
  participant U as You
  participant A as App
  participant S as Server
  U->>A: Enter email
  A->>S: POST /session
  S-->>A: Magic link sent
  A-->>U: Check your inbox`,
  },
  {
    kind: 'plan',
    label: 'Plan',
    title: 'Plan: landing page',
    size: { w: 460, h: 360 },
    source: JSON.stringify(
      {
        goal: 'A landing page for the beta, with a sign-up form that checks emails.',
        steps: [
          { title: 'Sketch the page layout', detail: 'Hero, three feature blurbs, sign-up, footer.' },
          { title: 'Build the sign-up form', detail: 'Email field with inline validation and a success state.' },
          { title: 'Write the copy' },
        ],
      },
      null,
      2,
    ),
  },
];
