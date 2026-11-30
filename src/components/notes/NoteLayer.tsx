import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, CornerDownLeft, MapPin, RotateCcw, Send, Trash2, X } from 'lucide-react';
import type { LocatedAnchor, Note } from '../../../shared/types';
import { pinPoint } from '../../lib/anchors';
import { noteNumber, notes as store, useNotes, type NoteDraft } from '../../lib/notesStore';

const api = window.tandem;

interface Props {
  workspaceId: string;
  boardId: string;
  artifactId: string;
  /** Card body size in world px. */
  body: { w: number; h: number };
  located: Record<string, LocatedAnchor | null>;
  /** Hover highlight while placing a note on a native card. */
  hover: { x: number; y: number; w: number; h: number } | null;
  zoom: number;
  onError(err: unknown): void;
}

/** Pins, the open note's popover and the composer, drawn over one card's body. */
export function NoteLayer({ workspaceId, boardId, artifactId, body, located, hover, zoom, onError }: Props) {
  const all = useNotes((s) => s.notes);
  const openId = useNotes((s) => s.openId);
  const draft = useNotes((s) => s.draft);
  const mine = useMemo(() => all.filter((n) => n.artifactId === artifactId), [all, artifactId]);
  const myDraft = draft?.artifactId === artifactId ? draft : null;

  // Pins stay a readable size on screen, within reason, whatever the zoom.
  const pinScale = Math.min(2.4, Math.max(0.85, 1 / zoom));

  // Notes about the whole card (or whose spot can't be found) line up along the top right.
  let parked = 0;
  const pins = mine.map((n) => {
    const loc = located[n.id];
    const hasSpot = !!(n.anchor.nodeId || n.anchor.selector || n.anchor.textQuote || n.anchor.rect);
    if (loc && hasSpot) {
      const p = pinPoint(loc, n.anchor.at, body);
      const moved = loc.how === 'rect' && !!(n.anchor.selector || n.anchor.textQuote || n.anchor.nodeId);
      return { n, x: p.x, y: p.y, loc, moved };
    }
    const x = body.w - 16 - parked++ * 30 * pinScale;
    return { n, x, y: 30 * pinScale, loc: null, moved: hasSpot && n.status === 'open' };
  });
  const open = pins.find((p) => p.n.id === openId) ?? null;

  if (mine.length === 0 && !myDraft && !hover) return null;

  return (
    <div className="pointer-events-none absolute inset-0" data-note-ui>
      {hover && (
        <div
          className="absolute rounded-[3px] bg-accent/10 outline outline-2 outline-accent"
          style={{ left: hover.x, top: hover.y, width: hover.w, height: hover.h }}
        />
      )}
      {open?.loc && open.loc.w > 0 && (
        <div
          className="absolute rounded-[4px] outline outline-2 outline-offset-2 outline-accent/70"
          style={{ left: open.loc.x, top: open.loc.y, width: open.loc.w, height: open.loc.h }}
        />
      )}

      {pins.map(({ n, x, y, moved }) => (
        <Pin
          key={n.id}
          note={n}
          number={noteNumber(all, n.id)}
          x={x}
          y={y}
          scale={pinScale}
          active={n.id === openId}
          moved={moved}
          onClick={() => store.open(n.id === openId ? null : n.id)}
        />
      ))}

      {myDraft && (
        <Floating x={myDraft.point.x} y={myDraft.point.y} zoom={zoom}>
          <Composer workspaceId={workspaceId} boardId={boardId} draft={myDraft} number={all.length + 1} onError={onError} />
        </Floating>
      )}
      {open && (
        <Floating x={open.x} y={open.y} zoom={zoom}>
          <NotePopover
            workspaceId={workspaceId}
            boardId={boardId}
            note={open.n}
            number={noteNumber(all, open.n.id)}
            moved={open.moved}
            onError={onError}
          />
        </Floating>
      )}
    </div>
  );
}

function Pin(p: { note: Note; number: number; x: number; y: number; scale: number; active: boolean; moved: boolean; onClick(): void }) {
  const done = p.note.status === 'addressed';
  return (
    <button
      className={`pointer-events-auto absolute flex h-[24px] min-w-[24px] items-center justify-center rounded-full rounded-bl-[4px] px-1.5 text-[11px] font-semibold tabular-nums shadow-[0_2px_8px_rgba(0,0,0,0.45)] transition-[transform,background-color] duration-150 ${
        done
          ? 'bg-[#2f7d58] text-white/95 ring-1 ring-white/20'
          : p.moved
            ? 'border border-dashed border-accent bg-s1 text-accent'
            : 'bg-accent text-s0 ring-1 ring-black/20'
      } ${p.active ? 'ring-2 ring-fg/80' : ''}`}
      style={{
        left: p.x,
        top: p.y,
        transform: `translate(0, -100%) scale(${p.scale * (p.active ? 1.12 : 1)})`,
        transformOrigin: '0 100%',
        opacity: done && !p.active ? 0.8 : 1,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={p.onClick}
      title={p.note.body}
      aria-label={`Note ${p.number}${done ? ' (addressed)' : ''}`}
      data-note-pin={p.note.id}
    >
      {done ? <Check size={12} strokeWidth={3} /> : p.number}
    </button>
  );
}

/** A screen-sized panel attached to a world point on the card. */
function Floating({ x, y, zoom, children }: { x: number; y: number; zoom: number; children: React.ReactNode }) {
  return (
    <div
      className="pointer-events-auto absolute z-50"
      style={{ left: x, top: y, transform: `scale(${1 / zoom})`, transformOrigin: '0 0' }}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      data-note-ui
    >
      <div className="ml-[22px] -mt-[30px] w-[300px] rounded-xl border border-strong bg-s2 shadow-[0_16px_48px_rgba(0,0,0,0.5)]">
        {children}
      </div>
    </div>
  );
}

function Badge({ number, done }: { number: number; done?: boolean }) {
  return (
    <span
      className={`flex h-[20px] min-w-[20px] items-center justify-center rounded-full rounded-bl-[3px] px-1 text-[10.5px] font-semibold tabular-nums ${
        done ? 'bg-[#2f7d58] text-white' : 'bg-accent text-s0'
      }`}
    >
      {number}
    </span>
  );
}

function Composer({ workspaceId, boardId, draft, number, onError }: { workspaceId: string; boardId: string; draft: NoteDraft; number: number; onError(e: unknown): void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  useAutosize(ref, text);

  const save = async (send: boolean) => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      const n = await api.notes.create(workspaceId, boardId, { artifactId: draft.artifactId, anchor: draft.anchor, body });
      store.upsert(`${workspaceId}/${boardId}`, n);
      // Stay in note mode, ready for the next one.
      store.setPlacing(true);
      if (send) await api.agent.send(workspaceId, boardId, '', [n.id]);
    } catch (err) {
      setBusy(false);
      onError(err);
    }
  };

  return (
    <div className="p-2.5">
      <div className="mb-2 flex items-center gap-2 px-0.5">
        <Badge number={number} />
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-fg-3">{draft.anchor.label ?? spotName(draft.anchor)}</span>
        <IconButton label="Cancel (Esc)" onClick={() => store.startDraft(null)}>
          <X size={13} />
        </IconButton>
      </div>
      <textarea
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') store.startDraft(null);
          else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save(e.ctrlKey || e.metaKey);
          }
        }}
        rows={2}
        placeholder="What should change here?"
        className="max-h-[180px] w-full resize-none rounded-lg border border-subtle bg-s1 px-2.5 py-2 text-[13px] leading-relaxed text-fg outline-none placeholder:text-fg-3 focus:border-accent/60"
      />
      <div className="mt-2 flex items-center justify-end gap-1.5">
        <span className="mr-auto flex items-center gap-1 whitespace-nowrap pl-0.5 text-[10.5px] text-fg-3" title="Enter saves the note; Ctrl+Enter saves it and sends it to the AI">
          <CornerDownLeft size={10} /> to save
        </span>
        <button
          className="h-7 whitespace-nowrap rounded-md px-2 text-[12px] text-fg-2 hover:bg-s4 hover:text-fg disabled:opacity-40"
          disabled={!text.trim() || busy}
          onClick={() => void save(true)}
          title="Add the note and ask the AI to act on it now"
        >
          Send now
        </button>
        <button
          className="h-7 whitespace-nowrap rounded-md bg-accent px-2.5 text-[12px] font-medium text-s0 hover:bg-accent-hover disabled:opacity-40"
          disabled={!text.trim() || busy}
          onClick={() => void save(false)}
        >
          Add note
        </button>
      </div>
    </div>
  );
}

function NotePopover({ workspaceId, boardId, note, number, moved, onError }: { workspaceId: string; boardId: string; note: Note; number: number; moved: boolean; onError(e: unknown): void }) {
  const key = `${workspaceId}/${boardId}`;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.body);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useAutosize(ref, text);
  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);
  const done = note.status === 'addressed';

  const patch = async (p: Parameters<typeof api.notes.update>[3]) => {
    try {
      store.upsert(key, await api.notes.update(workspaceId, boardId, note.id, p));
    } catch (err) {
      onError(err);
    }
  };
  const saveEdit = async () => {
    const body = text.trim();
    setEditing(false);
    if (body && body !== note.body) await patch({ body });
    else setText(note.body);
  };
  const remove = async () => {
    store.remove(key, note.id);
    try {
      await api.notes.remove(workspaceId, boardId, note.id);
    } catch (err) {
      onError(err);
    }
  };
  const send = async () => {
    try {
      await api.agent.send(workspaceId, boardId, '', [note.id]);
      store.open(null);
    } catch (err) {
      onError(err);
    }
  };
  const [reply, setReply] = useState('');
  const [replying, setReplying] = useState(false);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  useAutosize(replyRef, reply);
  /** Answers the AI: reopens the note with the reply on it, and sends it along if asked. */
  const sendReply = async (andSend: boolean) => {
    const text = reply.trim();
    if (!text || replying) return;
    setReplying(true);
    try {
      store.upsert(key, await api.notes.update(workspaceId, boardId, note.id, { reply: text }));
      setReply('');
      if (andSend) {
        await api.agent.send(workspaceId, boardId, '', [note.id]);
        store.open(null);
      }
    } catch (err) {
      onError(err);
    } finally {
      setReplying(false);
    }
  };

  return (
    <div className="p-2.5">
      <div className="mb-1.5 flex items-center gap-2 px-0.5">
        <Badge number={number} done={done} />
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-fg-3">{note.anchor.label ?? spotName(note.anchor)}</span>
        <IconButton label="Close" onClick={() => store.open(null)}>
          <X size={13} />
        </IconButton>
      </div>

      {editing ? (
        <textarea
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => void saveEdit()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              setText(note.body);
              setEditing(false);
            } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void saveEdit();
            }
          }}
          rows={2}
          className="max-h-[180px] w-full resize-none rounded-lg border border-accent/60 bg-s1 px-2.5 py-2 text-[13px] leading-relaxed text-fg outline-none"
        />
      ) : (
        <div
          className={`cursor-text whitespace-pre-wrap rounded-lg px-1 py-1 text-[13px] leading-relaxed select-text ${done ? 'text-fg-2' : 'text-fg'}`}
          onDoubleClick={() => setEditing(true)}
          title="Double-click to edit"
        >
          {note.body}
        </div>
      )}

      {note.thread?.map((r, i) => (
        <div
          key={i}
          className={`mt-1.5 whitespace-pre-wrap rounded-lg px-2 py-1.5 text-[12px] leading-snug select-text ${
            r.by === 'ai' ? 'bg-s1 text-fg-2' : 'ml-4 bg-accent-dim text-fg'
          }`}
        >
          <span className="mr-1 text-[10.5px] font-medium uppercase tracking-wide text-fg-3">{r.by === 'ai' ? 'AI' : 'You'}</span>
          {r.text}
        </div>
      ))}
      {done && (
        <div className="mt-1.5 flex gap-1.5 rounded-lg bg-[#2f7d58]/15 px-2 py-1.5 text-[12px] leading-snug text-[#8fd3b0]">
          <Check size={13} className="mt-[1px] shrink-0" strokeWidth={2.6} />
          <span className="select-text">{note.resolution ?? 'Addressed'}</span>
        </div>
      )}
      {done && (
        <div className="mt-2">
          <textarea
            ref={replyRef}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') store.open(null);
              else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void sendReply(e.ctrlKey || e.metaKey);
              }
            }}
            rows={1}
            placeholder="Reply…"
            title="Enter saves the reply and reopens the note; Ctrl+Enter also sends it to the AI"
            className="max-h-[180px] w-full resize-none rounded-lg border border-subtle bg-s1 px-2.5 py-1.5 text-[12.5px] leading-relaxed text-fg outline-none placeholder:text-fg-3 focus:border-accent/60"
          />
          {reply.trim() && (
            <div className="mt-1.5 flex items-center justify-end gap-1.5">
              <button
                className="h-7 whitespace-nowrap rounded-md px-2 text-[12px] text-fg-2 hover:bg-s4 hover:text-fg disabled:opacity-40"
                disabled={replying}
                onClick={() => void sendReply(false)}
                title="Save the reply and reopen the note"
              >
                Reply
              </button>
              <button
                className="h-7 whitespace-nowrap rounded-md bg-accent px-2.5 text-[12px] font-medium text-s0 hover:bg-accent-hover disabled:opacity-40"
                disabled={replying}
                onClick={() => void sendReply(true)}
                title="Reply and ask the AI to act on it now"
              >
                Reply &amp; send
              </button>
            </div>
          )}
        </div>
      )}
      {moved && !done && (
        <div className="mt-1.5 flex items-center gap-1.5 px-1 text-[11.5px] text-fg-3">
          <MapPin size={11} /> The spot this was pinned to has changed since.
        </div>
      )}

      <div className="mt-2 flex items-center gap-1 border-t border-hairline pt-2">
        {done ? (
          <SmallButton onClick={() => void patch({ status: 'open' })}>
            <RotateCcw size={11} /> Reopen
          </SmallButton>
        ) : (
          <>
            <SmallButton primary onClick={() => void send()}>
              <Send size={11} /> Send to AI
            </SmallButton>
            <SmallButton onClick={() => void patch({ status: 'addressed' })}>
              <Check size={11} /> Resolve
            </SmallButton>
          </>
        )}
        <span className="flex-1" />
        <button
          className={`flex h-7 items-center gap-1 rounded-md px-1.5 text-[11.5px] ${
            confirmDelete ? 'bg-danger/15 text-danger' : 'text-fg-3 hover:bg-s4 hover:text-danger'
          }`}
          onClick={() => (confirmDelete ? void remove() : setConfirmDelete(true))}
          onMouseLeave={() => setConfirmDelete(false)}
          aria-label="Delete note"
          title="Delete note"
        >
          <Trash2 size={12} />
          {confirmDelete && 'Delete?'}
        </button>
      </div>
    </div>
  );
}

function spotName(a: Note['anchor']): string {
  return a.nodeId || a.selector || a.textQuote || a.rect ? 'A spot on this card' : 'The whole card';
}

function SmallButton({ primary, onClick, children }: { primary?: boolean; onClick(): void; children: React.ReactNode }) {
  return (
    <button
      className={`flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[12px] ${
        primary ? 'bg-accent-dim text-accent hover:bg-accent/25' : 'text-fg-2 hover:bg-s4 hover:text-fg'
      }`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick(): void; children: React.ReactNode }) {
  return (
    <button
      className="flex h-6 w-6 items-center justify-center rounded text-fg-3 hover:bg-s4 hover:text-fg"
      onClick={onClick}
      title={label}
      aria-label={label}
    >
      {children}
    </button>
  );
}

function useAutosize(ref: React.RefObject<HTMLTextAreaElement | null>, value: string) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 180)}px`;
  }, [ref, value]);
}
