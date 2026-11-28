import { useEffect, useRef, useState } from 'react';
import { ArrowUp, PanelRightClose } from 'lucide-react';

interface Message {
  id: number;
  role: 'user' | 'system';
  text: string;
}

interface Props {
  boardName: string;
  onCollapse: () => void;
}

/**
 * Slim side conversation for direction-setting. The agent isn't wired up yet,
 * so sent messages stay local and a system line says so.
 */
export function ConversationRail({ boardName, onCollapse }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const nextId = useRef(1);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  // Auto-grow the composer up to ~8 lines.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [draft]);

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    setMessages((m) => [
      ...m,
      { id: nextId.current++, role: 'user', text },
      ...(m.some((x) => x.role === 'system')
        ? []
        : [{ id: nextId.current++, role: 'system' as const, text: 'No AI is connected yet, so nothing will answer.' }]),
    ]);
  };

  return (
    <aside className="flex h-full w-[var(--rail-w)] flex-col border-l border-hairline bg-s1" aria-label="Conversation">
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-hairline px-3">
        <div className="min-w-0">
          <div className="text-[11px] uppercase tracking-[0.08em] text-fg-3">Conversation</div>
          <div className="truncate text-[12px] text-fg-2">{boardName}</div>
        </div>
        <button
          className="flex h-7 w-7 items-center justify-center rounded-md text-fg-3 hover:bg-s4 hover:text-fg"
          onClick={onCollapse}
          title="Hide conversation (Ctrl+\)"
          aria-label="Hide conversation"
        >
          <PanelRightClose size={15} />
        </button>
      </header>

      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-3 py-4">
        {messages.length === 0 ? (
          <div className="px-1 pt-6 text-[12.5px] leading-relaxed text-fg-3">
            Set direction here: what to build, what to change, what to try next. Answers show up on the board, not in this
            panel.
          </div>
        ) : (
          messages.map((m) =>
            m.role === 'user' ? (
              <div key={m.id} className="ml-6 whitespace-pre-wrap rounded-lg rounded-br-sm bg-s3 px-3 py-2 text-[13.5px] leading-relaxed text-fg select-text">
                {m.text}
              </div>
            ) : (
              <div key={m.id} className="px-1 text-[12px] italic text-fg-3">
                {m.text}
              </div>
            ),
          )
        )}
      </div>

      <div className="shrink-0 p-3 pt-0">
        <div className="flex items-end gap-2 rounded-xl border border-subtle bg-s2 p-2 transition-colors focus-within:border-strong">
          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            rows={1}
            placeholder="What should we build?"
            className="max-h-[168px] min-h-[24px] flex-1 resize-none bg-transparent px-1 py-0.5 text-[13.5px] leading-relaxed text-fg outline-none placeholder:text-fg-3"
            aria-label="Message"
          />
          <button
            onClick={send}
            disabled={!draft.trim()}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent text-s0 transition-opacity hover:bg-accent-hover disabled:opacity-25"
            aria-label="Send"
          >
            <ArrowUp size={15} strokeWidth={2.4} />
          </button>
        </div>
      </div>
    </aside>
  );
}
