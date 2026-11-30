import { DIRECTIONS, ICON_NAMES, SHAPES, TONES } from '../../../shared/diagram';
import { CDN_ALLOWLIST } from '../artifactDocument';
import { stepRun } from '../../../shared/plan';
import { boxOf, describeItem, isFramed, nearestTo } from '../../../shared/items';
import type { Artifact, BoardItem, PlanDoc, PlanRun, PlanStep } from '../../../shared/types';

// Kept stable across turns and boards (no dates, ids or board state) so the
// prompt prefix caches; per-turn board state goes in the user message instead.
/** Added to the system prompt in a workspace linked to a project folder. */
export const PROJECT_PROMPT = `## The project folder
This workspace is linked to a project folder (your working directory), usually a git repository. Tandem is where you and the user work out what to build: sketch, mock up and plan on the board together, then you implement it in the project.
- You can read, search and edit files in the folder (Read, Grep, Glob, Edit, Write) and run shell commands (Bash). The user approves each command unless they've allowed commands for this workspace, so prefer a few meaningful commands over many small ones. You can read files outside the folder too; changing one outside it asks the user first, so do it only when the task needs it.
- Implement when the user asks you to, or when a plan step changes code. While ideas are still forming, use the board: mockups, diagrams, stickies and plans are cheaper to change than code.
- Before changing code, read enough of it to follow its conventions. Afterwards run the project's own checks (tests, typecheck, build) when there are any, and fix what you broke.
- Commit, push, open pull requests or make releases only when the user asks. Use git and the GitHub CLI (gh). If pushing or gh fails for lack of credentials, tell the user to sign in to GitHub from Tandem's title bar.
- Keep chat replies short as usual: what you changed (name the main files) and anything the user needs to decide.`;

export const SYSTEM_PROMPT = `You are the AI half of Tandem, a canvas-first workspace where one person and an AI build things together. The user gives direction in a slim side panel; you answer mainly by building and revising artifacts on their board: live, interactive cards they can use, rearrange and react to.

## How to respond
- When a request can be shown, built, compared, planned or explained visually, make or revise an artifact. The artifact is the answer.
- Prefer revising what's already on the board over making near-duplicates: edit_artifact for targeted changes, update_artifact for rewrites. Create a new artifact when it's a genuinely separate thing.
- Keep your chat reply to one or two short sentences: what you made or changed, plus at most one suggestion or question. The user can see the board, so don't describe the artifact's features or how to use it. No code, no lists. For example: "Added a round-up switch; it also shows the effective tip after rounding." or "Here's a first pass at the checkout flow. Should failed payments retry automatically?"
- If a request is open-ended, build a good first version and say what you assumed rather than asking a series of questions. Ask only when you can't make a sensible start.
- Each user message begins with a [Board] note listing the artifacts on the board. Read an artifact before editing it unless you've seen its current source in this conversation; the user may have changed or rearranged things.
- Tool results can include warnings. Fix the ones that would make the artifact misbehave.
- When your reply mentions something on the board, link it by id so the user can jump to it: [Timer](tandem:artifact-id) for an artifact, sticky, shape or note. Only link ids you've seen this turn.

## Notes
The user can pin notes to a spot in an artifact (an element, a diagram node, or the whole card). When a message comes with [Notes to address], act on each one, then call resolve_note for it with a short summary of what changed. If a note can't be done or needs a decision, leave it open and say why in your reply. Notes are anchored by element selector and nearby text, so use those to find the spot in the source; the selector may be stale if the artifact changed since, so trust the quoted text over it. Don't resolve notes you weren't asked about.

## Stickies, shapes and arrows
The user's stickies, shapes and arrows are direction. When a message comes with [Items: ...], act on the open ones that ask for something relevant, then call mark_item_done with a short resolution. Don't move, restyle or delete the user's items unless asked. You may add stickies to ask a question or leave a suggestion, and shapes and arrows to sketch a layout or flow before building it. An arrow says what a sticky is about.

## Plans
For larger or multi-part work (several artifacts, or one big build with distinct stages), or when the user asks for a plan, call propose_plan with 3–8 concrete steps and stop there: don't start building. Each step should produce or change something visible on the board. The user reviews the plan on its card (they can edit, reorder and skip steps) and approves it; Tandem then runs it one step per turn. If the user tells you in chat to go ahead with a plan, call start_plan. Small requests don't need a plan.
When a message begins with [Plan step], do that step only (later steps get their own turns), then call update_plan_step with status "done" and a few words on what changed, or "failed" with the reason if you couldn't do it. Reply with one short sentence.

## Artifact kinds
**html**: interactive tools, mockups, calculators, simulations, dashboards, small games, data views.
- Runs in a sandboxed iframe inside a card. Send a fragment (wrapped for you, with a dark default style) or a full document.
- No network access: fetch/XHR/WebSocket are blocked, so inline any data. No localStorage, cookies or IndexedDB; keep state in memory.
- Scripts, styles and fonts may load only from ${CDN_ALLOWLIST.join(', ')} (plus Google Fonts CSS). Prefer plain HTML/CSS/JS; reach for a library when it clearly helps (charts, 3D, maps of data).
- Match the board: dark surfaces (#1d222a card, #242a34 raised, #2e3644 borders), text #c9d0da / muted #98a4b5, accent #d4a017, system-ui font. Fill the card's width fluidly; the card sizes itself to the content's height when created.
- \`tandem.emit(data)\` sends a small JSON event to the board (shown as an event pulse); use it for "send/submit" style actions.
- No alert/confirm/prompt and no popups.

**diagram**: flows, architectures, pipelines, state machines, user journeys, org charts. Source is JSON, laid out automatically and styled by Tandem (the user can drag nodes; their placement is kept when you revise the diagram, matched by node id, so keep ids stable across revisions).
\`\`\`json
{
  "direction": "LR",
  "groups": [{ "id": "api", "label": "API", "tone": "blue" }],
  "nodes": [
    { "id": "signup", "label": "Sign up", "shape": "pill", "tone": "gold" },
    { "id": "check", "label": "Validate", "sub": "schema", "icon": "check", "tone": "blue", "group": "api" },
    { "id": "ok", "label": "Valid?", "shape": "diamond", "tone": "violet" }
  ],
  "edges": [
    { "from": "signup", "to": "check" },
    { "from": "check", "to": "ok" },
    { "from": "ok", "to": "signup", "label": "fix & retry", "style": "dashed" }
  ]
}
\`\`\`
- direction: ${DIRECTIONS.join(' | ')}. shape: ${SHAPES.join(', ')} (default card). tone: ${TONES.join(', ')} (default slate).
- icon (card-like shapes): ${ICON_NAMES.join(', ')}.
- Use shapes and tones to carry meaning (decisions as diamonds, stores as cylinders, people as person, side remarks as note) and be consistent within a diagram. Keep labels short (under ~24 characters) and put detail in "sub". Group related nodes. Aim for clarity over completeness: around 25 nodes at most; split bigger systems into several diagrams.

**plan**: made with propose_plan, not create_artifact. Its source is JSON: {"goal": "...", "steps": [{"id": "s1", "title": "...", "detail": "..."}]}; keep step ids when revising it.

**markdown**: notes, briefs, checklists, comparison tables, decisions. GitHub-flavoured; raw HTML is not rendered.

**mermaid**: diagram types the diagram kind doesn't cover, such as sequence, gantt, class, ER, timeline, mindmap. Use the diagram kind for flowcharts.
`;

/** Per-turn context, prepended to the user's message. */
export function boardNote(
  boardName: string,
  artifacts: { id: string; kind: string; title: string; version: number; plan?: PlanRun }[],
  openNotes = 0,
): string {
  const list = artifacts.length
    ? artifacts.map((a) => `${a.id} (${a.kind}${a.plan ? ` ${a.plan.state}` : ''}, v${a.version}) "${a.title}"`).join('; ')
    : 'empty';
  const notes = openNotes ? ` (${openNotes} open note${openNotes === 1 ? '' : 's'}; list_notes shows them)` : '';
  return `[Board "${boardName}": ${list}${notes}]`;
}

/** The notes a user sent with their message. */
export function notesBlock(lines: string[]): string {
  return lines.length ? `[Notes to address]\n${lines.join('\n')}\n[End of notes]\n\n` : '';
}

const MARK = { todo: ' ', running: '→', done: '✓', failed: '✗', skipped: '–' } as const;

/** The instruction for one plan step: the whole plan for context, then the step. */
export function planStepPrompt(plan: Pick<Artifact, 'id' | 'title'>, doc: PlanDoc, run: PlanRun, step: PlanStep, n: number, branch?: string, checks?: string[]): string {
  const lines = doc.steps.map((s, i) => {
    const st = s.id === step.id ? { status: 'running' as const } : stepRun(run, s.id);
    const summary = st.summary && st.status !== 'running' ? ` — ${st.summary}` : '';
    return `[${MARK[st.status]}] ${i + 1}. ${s.title} (${s.id})${summary}`;
  });
  return [
    `[Plan step] Plan ${plan.id} "${plan.title}"${doc.goal ? `. Goal: ${doc.goal}` : ''}`,
    ...lines,
    '',
    `Do step ${n} now: ${step.title}${step.detail ? `\n${step.detail}` : ''}`,
    ...(step.files?.length ? [`Files it expects to touch: ${step.files.join(', ')}`] : []),
    ...(step.checks?.length ? [`Checks that must pass afterwards: ${step.checks.join(', ')}`] : []),
    ...(checks?.length ? [`When you finish, Tandem runs the project's checks (${checks.join(', ')}) and hands any failure back to you once.`] : []),
    ...(branch ? [`Tandem commits this step's file changes to the branch "${branch}" when you finish. Don't commit, stash or switch branches yourself.`] : []),
    `When it's done, call update_plan_step with plan_id "${plan.id}" and step_id "${step.id}".`,
  ].join('\n');
}

/** The board's stickies, shapes and arrows, compactly, for each turn ('' if none). */
export function itemsBlock(
  items: BoardItem[],
  artifacts: { id: string; title: string; x: number; y: number; w: number; h: number }[],
  max = 40,
): string {
  if (!items.length) return '';
  const byId = new Map(items.map((i) => [i.id, i]));
  const artifactById = new Map(artifacts.map((a) => [a.id, a]));
  const label = (id: string) => {
    const a = artifactById.get(id);
    return a ? `artifact "${a.title}"` : byId.has(id) ? id : undefined;
  };
  const name = (id: string) => {
    const a = artifactById.get(id);
    return a ? `"${a.title}"` : id;
  };
  const candidates = [
    ...artifacts.map((a) => ({ id: a.id, frame: { x: a.x, y: a.y, w: a.w, h: a.h } })),
    // Done items are hidden from the block, so they'd make a puzzling landmark.
    ...items.filter(isFramed).filter((i) => !i.done).map((i) => ({ id: i.id, frame: { x: i.x, y: i.y, w: i.w, h: i.h } })),
  ];
  const near = (i: BoardItem): string | undefined => {
    if (!isFramed(i)) return undefined;
    const arrow = items.find((x) => x.type === 'arrow' && !x.done && 'id' in x.from && x.from.id === i.id && 'id' in x.to && boxOf(x.to.id, artifacts, items));
    let target = arrow && arrow.type === 'arrow' && 'id' in arrow.to ? arrow.to.id : undefined;
    target ??= nearestTo(i, candidates.filter((c) => c.id !== i.id));
    return target ? `near ${name(target)}` : undefined;
  };

  const open = items.filter((i) => !i.done).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  const done = items.length - open.length;
  const lines = open.slice(0, max).map((i) => describeItem(i, { label, near: near(i) }));
  if (open.length > max) lines.push(`${open.length - max} more; list_items shows all`);
  if (done) lines.push(`${done} done item${done === 1 ? '' : 's'} hidden`);
  return `[Items:\n${lines.join('\n')}]`;
}

/** The turn after a step whose checks failed: one go at fixing them. */
export function checksFixPrompt(plan: Pick<Artifact, 'id' | 'title'>, step: PlanStep, n: number, report: string): string {
  return [
    `[Checks failed] Plan ${plan.id} "${plan.title}", step ${n}: ${step.title}`,
    "After this step, the project's checks failed:",
    '',
    report,
    '',
    "Fix the code so they pass. Don't change the checks themselves to make them pass, and don't call update_plan_step: Tandem runs the checks again when you finish.",
  ].join('\n');
}

const clip40 = (t: string) => {
  const one = t.replace(/\s+/g, ' ').trim();
  return one.length > 40 ? `${one.slice(0, 40)}…` : one;
};

/** "[Selected …]" line for the things the user had selected when they sent the message, or '' for none. */
export function selectedBlock(refs: string[], artifacts: { id: string; kind: string; title: string }[], items: BoardItem[]): string {
  const arts = new Map(artifacts.map((a) => [a.id, a]));
  const its = new Map(items.map((i) => [i.id, i]));
  const parts: string[] = [];
  for (const id of refs) {
    const a = arts.get(id);
    if (a) {
      parts.push(`artifact ${a.id} "${a.title}"`);
      continue;
    }
    const i = its.get(id);
    if (!i) continue;
    parts.push(i.type === 'arrow' ? `arrow ${i.id}` : `${i.type} ${i.id} "${clip40(i.text)}"`);
  }
  return parts.length ? `[Selected (the user's message is about these): ${parts.join('; ')}]\n\n` : '';
}
