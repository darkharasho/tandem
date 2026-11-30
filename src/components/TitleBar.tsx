import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, FolderGit2, FolderOpen, PanelRightOpen, Pencil, Plus, Settings, Terminal, Trash2, X } from 'lucide-react';
import type { Workspace, WorkspaceSummary } from '../../shared/types';
import { InlineEdit } from './InlineEdit';
import { UpdatePill } from './UpdatePill';
import { GitHubButton } from './GitHubButton';
import { BranchPill } from './BranchPill';
import { SettingsDialog } from './SettingsDialog';

interface Props {
  platform: string;
  workspaces: WorkspaceSummary[];
  workspace: Workspace;
  boardId: string;
  railOpen: boolean;
  storeRoot: string;
  onToggleRail: () => void;
  onSelectWorkspace: (id: string) => void;
  onCreateWorkspace: (name: string) => void;
  onOpenFolder: () => void;
  onSetAutoApproveShell: (on: boolean) => void;
  onRenameWorkspace: (name: string) => void;
  onRemoveWorkspace: () => void;
  onSelectBoard: (id: string) => void;
  onCreateBoard: () => void;
  onRenameBoard: (id: string, name: string) => void;
  onRemoveBoard: (id: string) => void;
  onShowPlan: (boardId: string, planId: string) => void;
}

export function TitleBar(p: Props) {
  const isMac = p.platform === 'darwin';
  const ownControls = p.platform === 'linux';
  const [editingBoard, setEditingBoard] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  return (
    <div
      className="drag flex h-[var(--titlebar-h)] shrink-0 items-center gap-2 border-b border-hairline bg-s0"
      style={{ paddingLeft: isMac ? 80 : 10, paddingRight: isMac || ownControls ? 0 : 150 }}
      onDoubleClick={(e) => ownControls && e.target === e.currentTarget && window.tandem.windowControls.maximizeToggle()}
    >
      <div className="flex items-center gap-2 pr-1">
        <TandemMark />
        <span className="text-[13px] font-semibold tracking-tight text-fg">Tandem</span>
      </div>
      <div className="h-4 w-px bg-subtle" />

      <WorkspaceMenu {...p} />
      {p.workspace.folder && <BranchPill workspaceId={p.workspace.id} onShowPlan={p.onShowPlan} />}

      <div className="h-4 w-px bg-subtle" />

      <nav className="no-drag flex min-w-0 items-center gap-0.5 overflow-x-auto" aria-label="Boards">
        {p.workspace.boards.map((b) => {
          const active = b.id === p.boardId;
          if (editingBoard === b.id) {
            return (
              <InlineEdit
                key={b.id}
                initial={b.name}
                className="h-7 w-40 text-[12px]"
                onCommit={(name) => {
                  setEditingBoard(null);
                  p.onRenameBoard(b.id, name);
                }}
                onCancel={() => setEditingBoard(null)}
              />
            );
          }
          return (
            <div
              key={b.id}
              className={`group flex h-7 shrink-0 items-center rounded-md text-[12px] ${
                active ? 'bg-s3 text-fg' : 'text-fg-2 hover:bg-s2 hover:text-fg'
              }`}
            >
              <button
                className="h-full max-w-[180px] truncate pl-2.5 pr-1.5"
                onClick={() => p.onSelectBoard(b.id)}
                onDoubleClick={() => setEditingBoard(b.id)}
                title="Double-click to rename"
              >
                {b.name}
              </button>
              {p.workspace.boards.length > 1 && (
                <ConfirmButton
                  className={`mr-1 h-5 w-5 ${active ? 'opacity-60' : 'opacity-0'} group-hover:opacity-100`}
                  label={`Delete board ${b.name}`}
                  onConfirm={() => p.onRemoveBoard(b.id)}
                  icon={<X size={12} />}
                />
              )}
            </div>
          );
        })}
        <button
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-3 hover:bg-s2 hover:text-fg"
          onClick={p.onCreateBoard}
          title="New board"
          aria-label="New board"
        >
          <Plus size={14} />
        </button>
      </nav>

      <div className="flex-1" />

      <UpdatePill />

      <GitHubButton />

      <button
        className="no-drag flex h-7 w-7 items-center justify-center rounded-md text-fg-2 hover:bg-s2 hover:text-fg"
        onClick={() => setSettingsOpen(true)}
        title="Settings"
        aria-label="Settings"
      >
        <Settings size={14} />
      </button>
      {settingsOpen && (
        <SettingsDialog workspace={p.workspace} onSetAutoApproveShell={p.onSetAutoApproveShell} onClose={() => setSettingsOpen(false)} />
      )}

      {!p.railOpen && (
        <button
          className="no-drag flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] text-fg-2 hover:bg-s2 hover:text-fg"
          onClick={p.onToggleRail}
          title="Show conversation (Ctrl+\)"
        >
          <PanelRightOpen size={14} />
          Conversation
        </button>
      )}
      {ownControls ? <WindowControls /> : isMac && <div className="w-2.5" />}
    </div>
  );
}

function WorkspaceMenu(p: Props) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'list' | 'new' | 'rename'>('list');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    setMode('list');
  };

  return (
    <div ref={ref} className="no-drag relative">
      <button
        className="flex h-7 max-w-[240px] items-center gap-1.5 rounded-md px-2 text-[12.5px] text-fg hover:bg-s2"
        onClick={() => (open ? close() : setOpen(true))}
        aria-haspopup="menu"
        aria-expanded={open}
        title={p.workspace.folder}
      >
        {p.workspace.folder && <FolderGit2 size={13} className="shrink-0 text-accent" />}
        <span className="truncate">{p.workspace.name}</span>
        <ChevronDown size={13} className="shrink-0 text-fg-3" />
      </button>

      {open && (
        <div
          className="absolute left-0 top-9 z-50 w-72 overflow-hidden rounded-xl border border-subtle bg-s3 shadow-2xl shadow-black/50"
          role="menu"
        >
          <div className="px-3 pb-1 pt-2.5 text-[10.5px] uppercase tracking-[0.08em] text-fg-3">Workspaces</div>
          <div className="max-h-72 overflow-y-auto px-1.5">
            {p.workspaces.map((w) => (
              <button
                key={w.id}
                role="menuitem"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-fg-2 hover:bg-s4 hover:text-fg"
                onClick={() => {
                  p.onSelectWorkspace(w.id);
                  close();
                }}
              >
                <span className="w-3.5 shrink-0 text-accent">{w.id === p.workspace.id && <Check size={13} />}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{w.name}</span>
                  {w.folder && <span className="truncate font-mono text-[10.5px] text-fg-3" title={w.folder}>{w.folder}</span>}
                </span>
                <span className="font-mono text-[10.5px] text-fg-3">{w.boardCount}</span>
              </button>
            ))}
          </div>

          <div className="mt-1.5 border-t border-hairline p-1.5">
            {mode === 'new' ? (
              <InlineEdit
                initial=""
                placeholder="Workspace name"
                className="h-8 w-full text-[12.5px]"
                onCommit={(name) => {
                  p.onCreateWorkspace(name);
                  close();
                }}
                onCancel={() => setMode('list')}
              />
            ) : mode === 'rename' ? (
              <InlineEdit
                initial={p.workspace.name}
                className="h-8 w-full text-[12.5px]"
                onCommit={(name) => {
                  p.onRenameWorkspace(name);
                  close();
                }}
                onCancel={() => setMode('list')}
              />
            ) : (
              <>
                <MenuAction icon={<Plus size={13} />} label="New blank workspace" onClick={() => setMode('new')} />
                <MenuAction
                  icon={<FolderOpen size={13} />}
                  label="Open folder…"
                  onClick={() => {
                    close();
                    p.onOpenFolder();
                  }}
                />
                {p.workspace.folder && (
                  <MenuAction
                    icon={<Terminal size={12} />}
                    label={p.workspace.autoApproveShell ? 'Ask before running commands' : 'Run commands without asking'}
                    onClick={() => {
                      p.onSetAutoApproveShell(!p.workspace.autoApproveShell);
                      close();
                    }}
                  />
                )}
                <MenuAction icon={<Pencil size={12} />} label="Rename this workspace" onClick={() => setMode('rename')} />
                {p.workspaces.length > 1 && (
                  <ConfirmMenuAction
                    label="Delete this workspace"
                    onConfirm={() => {
                      p.onRemoveWorkspace();
                      close();
                    }}
                  />
                )}
              </>
            )}
          </div>
          <div
            className="flex items-center gap-1.5 border-t border-hairline px-3 py-2 font-mono text-[10.5px] text-fg-3"
            title={p.workspace.folder ? `Project folder: ${p.workspace.folder}` : `Saved in ${p.storeRoot}`}
          >
            {p.workspace.folder ? <FolderGit2 size={11} className="shrink-0 text-accent" /> : <FolderOpen size={11} className="shrink-0" />}
            <span className="truncate select-text">{p.workspace.folder ?? p.storeRoot}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function MenuAction({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button
      role="menuitem"
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-fg-2 hover:bg-s4 hover:text-fg"
      onClick={onClick}
    >
      <span className="flex w-3.5 justify-center">{icon}</span>
      {label}
    </button>
  );
}

function ConfirmMenuAction({ label, onConfirm }: { label: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      role="menuitem"
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] ${
        armed ? 'bg-danger/15 text-danger' : 'text-fg-2 hover:bg-s4 hover:text-danger'
      }`}
      onClick={() => (armed ? onConfirm() : setArmed(true))}
      onMouseLeave={() => setArmed(false)}
    >
      <span className="flex w-3.5 justify-center">
        <Trash2 size={12} />
      </span>
      {armed ? 'Click again to delete (kept in .trash)' : label}
    </button>
  );
}

/** Two-click delete: the first click arms it, the second confirms. */
function ConfirmButton({
  label,
  onConfirm,
  icon,
  className = '',
}: {
  label: string;
  onConfirm: () => void;
  icon: React.ReactNode;
  className?: string;
}) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      className={`flex items-center justify-center rounded transition-opacity ${
        armed ? '!opacity-100 bg-danger/20 text-danger' : 'text-fg-3 hover:bg-s4 hover:text-fg'
      } ${className}`}
      onClick={(e) => {
        e.stopPropagation();
        if (armed) onConfirm();
        else setArmed(true);
      }}
      onMouseLeave={() => setArmed(false)}
      title={armed ? 'Click again to delete' : label}
      aria-label={label}
    >
      {armed ? <Trash2 size={11} /> : icon}
    </button>
  );
}

/** Minimize, maximize and close, drawn by Tandem on Linux. */
function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    void window.tandem.windowControls.isMaximized().then(setMaximized);
    return window.tandem.windowControls.onMaximized(setMaximized);
  }, []);
  const btn = 'flex h-full w-11 items-center justify-center text-fg-2 transition-colors';
  const wc = window.tandem.windowControls;
  return (
    <div className="no-drag ml-1 flex h-full self-stretch">
      <button className={`${btn} hover:bg-s3 hover:text-fg`} onClick={wc.minimize} aria-label="Minimize" title="Minimize">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4">
          <path d="M1 5.5 H9" />
        </svg>
      </button>
      <button
        className={`${btn} hover:bg-s3 hover:text-fg`}
        onClick={wc.maximizeToggle}
        aria-label={maximized ? 'Restore' : 'Maximize'}
        title={maximized ? 'Restore' : 'Maximize'}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.3">
            <path d="M1 3 H7 V9 H1 Z" />
            <path d="M3 3 V1 H9 V7 H7" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.3">
            <path d="M1 1 H9 V9 H1 Z" />
          </svg>
        )}
      </button>
      <button className={`${btn} hover:bg-[#c42b1c] hover:text-white`} onClick={wc.close} aria-label="Close" title="Close">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4">
          <path d="M1 1 L9 9 M9 1 L1 9" />
        </svg>
      </button>
    </div>
  );
}

function TandemMark() {
  // Two overlapping strokes: one person, one AI, one thing.
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="3" y="3" width="12" height="12" rx="3.5" stroke="var(--accent)" strokeWidth="2" />
      <rect x="9" y="9" width="12" height="12" rx="3.5" stroke="var(--accent-2)" strokeWidth="2" opacity="0.85" />
    </svg>
  );
}
