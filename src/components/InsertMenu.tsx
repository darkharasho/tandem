import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Code2, FileText, ListChecks, Network, Plus, Workflow } from 'lucide-react';
import type { ArtifactKind } from '../../shared/types';
import { SAMPLES, type Sample } from '../lib/samples';

const ICON: Record<ArtifactKind, React.ReactNode> = {
  html: <Code2 size={13} />,
  markdown: <FileText size={13} />,
  mermaid: <Workflow size={13} />,
  diagram: <Network size={13} />,
  plan: <ListChecks size={13} />,
};

export function InsertMenu({ onInsert }: { onInsert: (s: Sample) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        className="flex h-8 items-center gap-1.5 rounded-lg border border-subtle bg-s1/90 pl-2.5 pr-2 text-[12.5px] text-fg backdrop-blur hover:bg-s3"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Plus size={14} className="text-accent" />
        Insert
        <ChevronDown size={13} className="text-fg-3" />
      </button>
      {open && (
        <div className="absolute bottom-full left-0 mb-1.5 w-56 rounded-xl border border-subtle bg-s3 p-1.5 shadow-2xl shadow-black/40" role="menu">
          {SAMPLES.map((s) => (
            <button
              key={s.kind}
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[12.5px] text-fg-2 hover:bg-s4 hover:text-fg"
              onClick={() => {
                setOpen(false);
                onInsert(s);
              }}
            >
              <span className="text-fg-3">{ICON[s.kind]}</span>
              {s.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
