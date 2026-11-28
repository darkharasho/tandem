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
    kind: 'mermaid',
    label: 'Mermaid diagram',
    title: 'How Tandem works',
    size: { w: 520, h: 340 },
    source: `flowchart LR
  You -->|direction| Conversation
  Conversation --> AI
  AI -->|artifacts| Board
  Board -->|notes & plans| AI
  You -->|use, pin notes| Board`,
  },
];
