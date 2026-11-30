import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowUp, Brain, Check, ChevronDown, Eraser, FileCode2, FilePen, FilePlus2, ListChecks, MessageSquare, PanelRightClose, Send, Square, Tag, Terminal, Trash2, X } from 'lucide-react';
import type { ActivityItem, ApprovalDecision, ApprovalRequest, ConversationMessage, Note } from '../../shared/types';
import { noteNumber, useNotes } from '../lib/notesStore';
import { highlightOnBoard, revealAny, revealArtifact, revealItem, revealNote } from './BoardView';
import { AI_COLOR } from '../lib/presence';

const api = window.tandem;

interface Props {
  workspaceId: string;
  boardId: string;
  boardName: string;
  /** What's selected on the board; it goes along with the next message. */
  selection: string[];
  /** A label for every artifact and item on the board, by id. */
  boardRefs: Record<string, string>;
  onCollapse: () => void;
}

/** Labels of the board's things, for links and chips in the conversation. */
const RefsContext = createContext<Record<string, string>>({});

interface Live {
  id: string;
  text: string;
  activity: ActivityItem[];
  /** Summarized reasoning so far (live only; not saved). */
  thinking: string;
  /** What the model is doing right now, when known. */
  label: string | null;
  startedAt: number;
}

const newLive = (id: string, text = ''): Live => ({ id, text, activity: [], thinking: '', label: null, startedAt: Date.now() });

/** The slim side conversation: direction in, short notes out (the work lands on the board). */
export function ConversationRail({ workspaceId, boardId, boardName, selection, boardRefs, onCollapse }: Props) {
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [live, setLive] = useState<Live | null>(null);
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  // A running plan keeps the board busy between its steps' turns too.
  const [planBusy, setPlanBusy] = useState(false);
  // Shell commands the AI is waiting to run (project workspaces).
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const running = live !== null || planBusy;

  // Load this board's history (and whether a reply is still in flight).
  useEffect(() => {
    let alive = true;
    setMessages([]);
    setLive(null);
    setPlanBusy(false);
    setNotice(null);
    setApprovals([]);
    Promise.all([
      api.agent.conversation(workspaceId, boardId),
      api.agent.running(workspaceId, boardId),
      api.agent.pendingApprovals(workspaceId, boardId),
    ])
      .then(([c, isRunning, waiting]) => {
        if (!alive) return;
        setMessages(c.messages);
        setApprovals(waiting);
        // Switched back mid-reply: earlier deltas went to the other view; show progress from here on.
        if (isRunning) setLive(newLive('pending'));
        // …and if that was a plan, stay busy until its run ends.
        if (isRunning && c.messages.at(-1)?.planStep) setPlanBusy(true);
      })
      .catch((err: unknown) => alive && setNotice(err instanceof Error ? err.message : String(err)));
    return () => {
      alive = false;
    };
  }, [workspaceId, boardId]);

  useEffect(
    () =>
      api.agent.onEvent((e) => {
        if (e.workspaceId !== workspaceId || e.boardId !== boardId) return;
        switch (e.type) {
          case 'start':
            setMessages((m) => [...m, e.user]);
            setLive(newLive(e.assistantId));
            stick.current = true;
            break;
          case 'text':
            setLive((l) => (l ? { ...l, text: l.text + e.delta } : newLive('pending', e.delta)));
            break;
          case 'thinking':
            setLive((l) => (l ? { ...l, thinking: l.thinking + e.delta } : { ...newLive('pending'), thinking: e.delta }));
            break;
          case 'progress':
            setLive((l) => (l ? { ...l, label: e.label } : { ...newLive('pending'), label: e.label }));
            break;
          case 'activity':
            setLive((l) => (l ? { ...l, activity: [...l.activity, e.item] } : l));
            break;
          case 'done':
            setMessages((m) => (m.some((x) => x.id === e.message.id) ? m : [...m, e.message]));
            setLive(null);
            break;
          case 'busy':
            setPlanBusy(e.busy);
            break;
          case 'approval':
            setApprovals((a) => (a.some((x) => x.id === e.request.id) ? a : [...a, e.request]));
            stick.current = true;
            break;
          case 'approvalDone':
            setApprovals((a) => a.filter((x) => x.id !== e.id));
            break;
        }
      }),
    [workspaceId, boardId],
  );

  // Follow the bottom while streaming, unless the user scrolled up to read.
  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, live]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [draft]);

  const allNotes = useNotes((s) => s.notes);
  const openNotes = useMemo(() => allNotes.filter((n) => n.status === 'open'), [allNotes]);

  // The selection goes with the message, minus any chip the user dropped for this one.
  const [dropped, setDropped] = useState<string[]>([]);
  useEffect(() => setDropped([]), [selection]);
  const refs = useMemo(() => selection.filter((id) => boardRefs[id] !== undefined && !dropped.includes(id)), [selection, boardRefs, dropped]);

  const send = useCallback(
    async (noteIds?: string[]) => {
      const text = draft.trim();
      if ((!text && !noteIds?.length) || running) return;
      setDraft('');
      setNotice(null);
      try {
        await api.agent.send(workspaceId, boardId, text, noteIds, refs);
        // Sent with this message; a new selection starts the next one's.
        setDropped((d) => [...d, ...refs]);
      } catch (err) {
        setDraft(text);
        setNotice(err instanceof Error ? err.message : String(err));
      }
    },
    [draft, running, workspaceId, boardId, refs],
  );

  const reset = async () => {
    setConfirmReset(false);
    try {
      await api.agent.reset(workspaceId, boardId);
      setMessages([]);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <RefsContext.Provider value={boardRefs}>
      <aside className="flex h-full w-[var(--rail-w)] flex-col border-l border-hairline bg-s1" aria-label="Conversation">
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-hairline px-3">
          <div className="min-w-0">
            <div className="text-[11px] uppercase tracking-[0.08em] text-fg-3">Conversation</div>
            <div className="truncate text-[12px] text-fg-2">{boardName}</div>
          </div>
          <div className="flex items-center gap-0.5">
            {messages.length > 0 && (
              <button
                className={`flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] ${
                  confirmReset ? 'bg-danger/15 text-danger' : 'text-fg-3 hover:bg-s4 hover:text-fg'
                }`}
                onClick={() => (confirmReset ? void reset() : setConfirmReset(true))}
                onMouseLeave={() => setConfirmReset(false)}
                disabled={running}
                title="Start a new conversation (the board stays as it is)"
              >
                <Eraser size={13} />
                {confirmReset && 'New conversation?'}
              </button>
            )}
            <button
              className="flex h-7 w-7 items-center justify-center rounded-md text-fg-3 hover:bg-s4 hover:text-fg"
              onClick={onCollapse}
              title="Hide conversation (Ctrl+\\)"
              aria-label="Hide conversation"
            >
              <PanelRightClose size={15} />
            </button>
          </div>
        </header>

        <div
          ref={listRef}
          className="flex-1 space-y-4 overflow-y-auto px-3 py-4"
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {messages.length === 0 && !live ? (
            <div className="space-y-3 px-1 pt-6 text-[12.5px] leading-relaxed text-fg-3">
              <p>Set direction here: what to build, what to change, what to try next. The work shows up on the board.</p>
              <p className="text-fg-3/80">Try “a pomodoro timer with a session log”, or “diagram how our checkout works”.</p>
            </div>
          ) : (
            messages.map((m) => <Message key={m.id} m={m} notes={allNotes} />)
          )}
          {live && <LiveReply live={live} />}
        </div>

        <div className="shrink-0 p-3 pt-0">
          {notice && <div className="mb-2 px-1 text-[12px] text-danger select-text">{notice}</div>}
          {approvals.map((r) => (
            <ApprovalCard
              key={r.id}
              request={r}
              onDecide={(d) =>
                void api.agent.approve(workspaceId, boardId, r.id, d).catch((err: unknown) => setNotice(err instanceof Error ? err.message : String(err)))
              }
            />
          ))}
          {openNotes.length > 0 && (
            <NotesTray notes={openNotes} all={allNotes} running={running} hasDraft={!!draft.trim()} onSend={() => void send(openNotes.map((n) => n.id))} />
          )}
          {refs.length > 0 && (
            <div className="mb-1.5 flex flex-wrap items-center gap-1 px-1 text-[11px] text-fg-3">
              <span>With</span>
              {refs.map((id) => (
                <span
                  key={id}
                  className="flex max-w-[180px] items-center gap-1 rounded-md border border-subtle bg-s2 py-0.5 pl-1.5 pr-0.5 text-[11.5px] text-fg-2"
                  onMouseEnter={() => highlightOnBoard(id)}
                  onMouseLeave={() => highlightOnBoard(null)}
                >
                  <span className="truncate">{boardRefs[id]}</span>
                  <button
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-fg-3 hover:bg-s4 hover:text-fg"
                    onClick={() => {
                      highlightOnBoard(null);
                      setDropped((d) => [...d, id]);
                    }}
                    aria-label={`Don't send ${boardRefs[id]}`}
                    title="Leave this out of the message"
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2 rounded-xl border border-subtle bg-s2 p-2 transition-colors focus-within:border-strong">
            <textarea
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={1}
              placeholder={planBusy ? 'Running the plan…' : running ? 'Working on it…' : 'What should we build?'}
              className="max-h-[168px] min-h-[24px] flex-1 resize-none bg-transparent px-1 py-0.5 text-[13.5px] leading-relaxed text-fg outline-none placeholder:text-fg-3"
              aria-label="Message"
            />
            {running ? (
              <button
                onClick={() => void api.agent.stop(workspaceId, boardId)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-s4 text-fg hover:bg-danger/80"
                aria-label="Stop"
                title="Stop"
              >
                <Square size={11} fill="currentColor" />
              </button>
            ) : (
              <button
                onClick={() => void send()}
                disabled={!draft.trim()}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent text-s0 transition-opacity hover:bg-accent-hover disabled:opacity-25"
                aria-label="Send"
              >
                <ArrowUp size={15} strokeWidth={2.4} />
              </button>
            )}
          </div>
        </div>
      </aside>
    </RefsContext.Provider>
  );
}

function Message({ m, notes }: { m: ConversationMessage; notes: Note[] }) {
  if (m.planStep) {
    return (
      <button
        className="flex w-full items-center gap-2 pt-1 text-left text-[11.5px] text-fg-3 hover:text-fg-2"
        onClick={() => revealArtifact(m.planStep!.planId)}
        title="Show the plan"
      >
        <ListChecks size={12} className="shrink-0 text-accent" />
        <span className="min-w-0 truncate">{m.text}</span>
        <span className="h-px flex-1 bg-hairline" />
      </button>
    );
  }
  if (m.role === 'user') {
    return (
      <div className="ml-6 space-y-2 rounded-lg rounded-br-sm bg-s3 px-3 py-2">
        <div className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-fg select-text">{m.text}</div>
        {m.noteIds && m.noteIds.length > 0 && <NoteChips ids={m.noteIds} notes={notes} />}
        {m.refs && m.refs.length > 0 && <RefChips ids={m.refs} />}
      </div>
    );
  }
  return (
    <div className="space-y-2 px-1">
      {m.activity && <Activity items={m.activity} />}
      {m.text && <ReplyText text={m.text} />}
      {m.error && <div className="text-[12px] leading-relaxed text-danger select-text">{m.error}</div>}
      {m.stopped && <div className="text-[11.5px] italic text-fg-3">Stopped</div>}
    </div>
  );
}

function LiveReply({ live }: { live: Live }) {
  const elapsed = useElapsed(live.startedAt);
  const fallback = live.activity.length ? (live.activity.some((i) => !onBoard(i) && i.kind !== 'deleted') ? 'Working' : 'Working on the board') : 'Thinking';
  return (
    <div className="space-y-2 px-1">
      {live.thinking.trim() && <Thoughts text={live.thinking} settled={!!live.text || live.activity.length > 0} />}
      {live.activity.length > 0 && <Activity items={live.activity} />}
      {live.text ? <ReplyText text={live.text} /> : null}
      <div className="flex items-center gap-1.5 text-[11.5px] text-fg-3" aria-live="polite">
        <span className="flex shrink-0 gap-0.5">
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="h-1 w-1 animate-pulse rounded-full bg-accent"
              style={{ animationDelay: `${i * 160}ms` }}
            />
          ))}
        </span>
        <span className="min-w-0 truncate">{live.label ?? fallback}…</span>
        {elapsed >= 3 && <span className="ml-auto shrink-0 tabular-nums text-fg-3/70">{formatElapsed(elapsed)}</span>}
      </div>
    </div>
  );
}

/** Seconds since `from`, ticking once a second. */
function useElapsed(from: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return Math.max(0, Math.floor((now - from) / 1000));
}

const formatElapsed = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`);

/**
 * The model's reasoning as it streams: the latest few lines, fading at the top,
 * expandable to the whole thing. Folds to a one-line toggle once the reply
 * itself starts arriving.
 */
function Thoughts({ text, settled }: { text: string; settled: boolean }) {
  const [open, setOpen] = useState(false);
  const tailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = tailRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text, open]);
  const showTail = open || !settled;
  return (
    <div className="rounded-md border border-hairline bg-s2/60">
      <button
        className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-[11px] text-fg-3 hover:text-fg-2"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <Brain size={11} className="shrink-0 text-accent/80" />
        <span>{settled ? 'Reasoning' : 'Reasoning…'}</span>
        <ChevronDown size={11} className={`ml-auto shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {showTail && (
        <div
          ref={tailRef}
          className={`overflow-y-auto whitespace-pre-wrap px-2 pb-1.5 text-[11.5px] leading-relaxed text-fg-3 select-text ${
            open ? 'max-h-64' : 'max-h-[4.6em] overflow-hidden [mask-image:linear-gradient(to_bottom,transparent,black_45%)]'
          }`}
        >
          {text.trim()}
        </div>
      )}
    </div>
  );
}

/** A command the AI wants to run, or a file outside the project folder it wants to change: allow it, allow all of them here, or decline. */
function ApprovalCard({ request, onDecide }: { request: ApprovalRequest; onDecide: (d: ApprovalDecision) => void }) {
  const edit = request.kind === 'edit';
  const Icon = edit ? FilePen : Terminal;
  return (
    <div className="mb-2 rounded-xl border border-accent/40 bg-s2 p-2.5" role="alertdialog" aria-label={edit ? 'Change this file?' : 'Run this command?'}>
      <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] text-fg-2">
        <Icon size={12} className="text-accent" />
        {request.description || (edit ? 'Change a file outside the project folder?' : 'Run this command?')}
      </div>
      <pre className="mb-2 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md bg-s0 px-2 py-1.5 font-mono text-[11.5px] text-fg select-text">
        {request.command}
      </pre>
      <div className="flex flex-wrap gap-1.5">
        <button className="h-7 rounded-md bg-accent px-2.5 text-[12px] font-medium text-s0 hover:bg-accent-hover" onClick={() => onDecide('allow')}>
          {edit ? 'Allow' : 'Run'}
        </button>
        <button
          className="h-7 rounded-md border border-subtle px-2.5 text-[12px] text-fg-2 hover:bg-s4 hover:text-fg"
          onClick={() => onDecide('always')}
          title="Allow this and later commands, and changes outside the project folder, in this workspace without asking (change it in the workspace menu)"
        >
          Always allow here
        </button>
        <button className="h-7 rounded-md px-2.5 text-[12px] text-fg-3 hover:bg-s4 hover:text-danger" onClick={() => onDecide('deny')}>
          {edit ? "Don't allow" : "Don't run"}
        </button>
      </div>
    </div>
  );
}

const ACTIVITY_ICON = {
  created: <FilePlus2 size={11} />,
  updated: <FilePen size={11} />,
  renamed: <Tag size={11} />,
  deleted: <Trash2 size={11} />,
  done: <Check size={11} />,
  file: <FileCode2 size={11} />,
  command: <Terminal size={11} />,
};
const ACTIVITY_VERB = { created: 'Created', updated: 'Updated', renamed: 'Renamed', deleted: 'Deleted', done: 'Finished', file: 'Edited', command: 'Ran' };
/** Board changes can be shown on the board; file edits and commands can't. */
const onBoard = (i: ActivityItem) => i.kind !== 'deleted' && i.kind !== 'file' && i.kind !== 'command';
const activityKey = (i: ActivityItem) => `${i.kind}:${i.artifactId ?? i.itemId ?? i.title}`;

function Activity({ items }: { items: ActivityItem[] }) {
  // Collapse repeats (several edits to one artifact) into a single chip.
  const seen = new Map<string, ActivityItem>();
  for (const i of items) {
    const k = activityKey(i);
    seen.delete(k);
    seen.set(k, i);
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {[...seen.values()].map((i) => (
        <button
          key={activityKey(i)}
          className={`flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[11.5px] ${
            i.kind === 'deleted'
              ? 'cursor-default border-subtle text-fg-3'
              : onBoard(i)
                ? 'border-accent/30 bg-accent-dim text-fg-2 hover:border-accent/60 hover:text-fg'
                : 'cursor-default border-subtle text-fg-2'
          }`}
          onClick={() => {
            if (!onBoard(i)) return;
            if (i.itemId) revealItem(i.itemId);
            else if (i.artifactId) revealArtifact(i.artifactId);
          }}
          onMouseEnter={() => onBoard(i) && highlightOnBoard(i.itemId ?? i.artifactId ?? null)}
          onMouseLeave={() => highlightOnBoard(null)}
          title={onBoard(i) ? 'Show on the board' : i.title}
        >
          <span className={i.kind === 'deleted' ? '' : 'text-accent'}>{ACTIVITY_ICON[i.kind]}</span>
          <span className={`truncate ${i.kind === 'command' ? 'font-mono' : ''}`}>
            {ACTIVITY_VERB[i.kind]} <span className="text-fg">{i.title}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

const BOARD_LINK = /^tandem:(.+)$/;

function ReplyText({ text }: { text: string }) {
  const refs = useContext(RefsContext);
  const noteIds = useNotes((s) => s.notes);
  return (
    <div className="md-body md-compact select-text">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(u) => (BOARD_LINK.test(u) ? u : defaultUrlTransform(u))}
        components={{
          a: ({ href, children }) => {
            const id = href?.match(BOARD_LINK)?.[1];
            if (id !== undefined) {
              // A link to something on the board; plain text if it's gone.
              if (refs[id] === undefined && !noteIds.some((n) => n.id === id)) return <>{children}</>;
              return (
                <button
                  className="mx-px inline rounded px-1 py-px align-baseline font-medium hover:brightness-125"
                  style={{ color: AI_COLOR, background: `${AI_COLOR}1f` }}
                  onClick={() => revealAny(id)}
                  onMouseEnter={() => highlightOnBoard(id)}
                  onMouseLeave={() => highlightOnBoard(null)}
                  title="Show on the board"
                >
                  {children}
                </button>
              );
            }
            return (
              <a
                href={href}
                onClick={(e) => {
                  e.preventDefault();
                  if (href && /^https?:\/\//.test(href)) window.open(href);
                }}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** The board things a message was about; each shows its thing on the board. */
function RefChips({ ids }: { ids: string[] }) {
  const refs = useContext(RefsContext);
  const known = ids.filter((id) => refs[id] !== undefined);
  if (!known.length) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {known.map((id) => (
        <button
          key={id}
          className="flex max-w-full items-center rounded-md border border-subtle bg-s2 px-1.5 py-0.5 text-[11.5px] text-fg-2 hover:border-strong hover:text-fg"
          onClick={() => revealAny(id)}
          onMouseEnter={() => highlightOnBoard(id)}
          onMouseLeave={() => highlightOnBoard(null)}
          title="Show on the board"
        >
          <span className="truncate">{refs[id]}</span>
        </button>
      ))}
    </div>
  );
}

/** The notes a message carried; each opens its pin on the board. */
function NoteChips({ ids, notes }: { ids: string[]; notes: Note[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {ids.map((id) => {
        const n = notes.find((x) => x.id === id);
        if (!n) {
          return (
            <span key={id} className="rounded-md border border-subtle px-1.5 py-0.5 text-[11px] text-fg-3">
              Deleted note
            </span>
          );
        }
        const done = n.status === 'addressed';
        return (
          <button
            key={id}
            className="flex max-w-full items-center gap-1.5 rounded-md border border-subtle bg-s2 px-1.5 py-0.5 text-[11.5px] text-fg-2 hover:border-strong hover:text-fg"
            onClick={() => revealNote(id)}
            title={n.body}
          >
            <span
              className={`flex h-[15px] min-w-[15px] items-center justify-center rounded-full rounded-bl-[2px] px-0.5 text-[9.5px] font-semibold ${
                done ? 'bg-[#2f7d58] text-white' : 'bg-accent text-s0'
              }`}
            >
              {noteNumber(notes, id)}
            </span>
            <span className="truncate">{n.body}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Open notes waiting for the AI, with one button to send them all. */
function NotesTray({ notes, all, running, hasDraft, onSend }: { notes: Note[]; all: Note[]; running: boolean; hasDraft: boolean; onSend(): void }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="mb-2 rounded-xl border border-accent/25 bg-accent-dim/60">
      <div className="flex items-center gap-1 py-1 pl-2 pr-1">
        <button
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-1 text-left text-[12px] text-fg-2 hover:text-fg"
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
        >
          <MessageSquare size={13} className="shrink-0 text-accent" />
          <span className="truncate">
            {notes.length} open note{notes.length === 1 ? '' : 's'}
          </span>
          <ChevronDown size={12} className={`shrink-0 text-fg-3 transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </button>
        <button
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[12px] font-medium text-s0 hover:bg-accent-hover disabled:opacity-40"
          onClick={onSend}
          disabled={running}
          title={hasDraft ? 'Send your message with the open notes' : 'Ask the AI to act on the open notes'}
        >
          <Send size={11} />
          {hasDraft ? 'Send with notes' : 'Send to AI'}
        </button>
      </div>
      {expanded && (
        <div className="max-h-48 space-y-0.5 overflow-y-auto border-t border-accent/15 p-1">
          {notes.map((n) => (
            <button
              key={n.id}
              className="flex w-full items-start gap-2 rounded-md px-1.5 py-1 text-left text-[12px] text-fg-2 hover:bg-s3 hover:text-fg"
              onClick={() => revealNote(n.id)}
            >
              <span className="mt-[1px] flex h-[16px] min-w-[16px] items-center justify-center rounded-full rounded-bl-[2px] bg-accent px-0.5 text-[10px] font-semibold text-s0">
                {noteNumber(all, n.id)}
              </span>
              <span className="line-clamp-2">{n.body}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
