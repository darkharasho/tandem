import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { Board, Workspace, WorkspaceSummary } from '../shared/types';
import { TitleBar } from './components/TitleBar';
import { BoardView, revealArtifact } from './components/BoardView';
import { ConversationRail } from './components/ConversationRail';

const api = window.tandem;
const LAST_KEY = 'tandem:last';
const RAIL_KEY = 'tandem:railOpen';

type Last = { workspaceId?: string; boards?: Record<string, string> };

function readLast(): Last {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}') as Last;
  } catch {
    return {};
  }
}
function writeLast(wsId: string, boardId: string) {
  const last = readLast();
  localStorage.setItem(LAST_KEY, JSON.stringify({ workspaceId: wsId, boards: { ...last.boards, [wsId]: boardId } }));
}

const clip30 = (t: string) => {
  const one = t.replace(/\s+/g, ' ').trim();
  return one.length > 30 ? `${one.slice(0, 30)}…` : one;
};

/** A short label for every artifact and item on the board, by id. */
function refLabels(b: Board): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of b.artifacts) out[a.id] = a.title;
  for (const i of b.items) out[i.id] = i.type === 'arrow' ? 'Arrow' : clip30(i.text) || (i.type === 'sticky' ? 'Sticky' : 'Shape');
  return out;
}

export default function App() {
  const [root, setRoot] = useState('');
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [railOpen, setRailOpen] = useState(() => localStorage.getItem(RAIL_KEY) !== 'false');
  const [error, setError] = useState<string | null>(null);
  // What's selected on the board; the rail sends it with the next message.
  const [selection, setSelection] = useState<string[]>([]);
  const boardRefs = useMemo(() => (board ? refLabels(board) : {}), [board]);

  const fail = useCallback((err: unknown) => {
    console.error(err);
    setError(err instanceof Error ? err.message : String(err));
  }, []);

  const refreshList = useCallback(async () => setWorkspaces(await api.workspaces.list()), []);

  const openBoard = useCallback(async (ws: Workspace, boardId?: string) => {
    const id = boardId && ws.boards.some((b) => b.id === boardId) ? boardId : ws.boards[0].id;
    const b = await api.boards.get(ws.id, id);
    setWorkspace(ws);
    setBoard(b);
    writeLast(ws.id, b.id);
  }, []);

  const openWorkspace = useCallback(
    async (id: string) => {
      const ws = await api.workspaces.get(id);
      await openBoard(ws, readLast().boards?.[id]);
    },
    [openBoard],
  );

  // Boot: open the last workspace, or make a first one so there's always a board.
  useEffect(() => {
    (async () => {
      setRoot(await api.workspaces.root());
      let list = await api.workspaces.list();
      if (list.length === 0) {
        await api.workspaces.create('Scratch');
        list = await api.workspaces.list();
      }
      setWorkspaces(list);
      const last = readLast().workspaceId;
      await openWorkspace(list.find((w) => w.id === last)?.id ?? list[0].id);
    })().catch(fail);
  }, [fail, openWorkspace]);

  useEffect(() => {
    localStorage.setItem(RAIL_KEY, String(railOpen));
  }, [railOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
        e.preventDefault();
        setRailOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // "Always allow here" on a command changes the workspace in main; pick that up.
  const workspaceId = workspace?.id;
  useEffect(() => {
    if (!workspaceId) return;
    return api.agent.onEvent((e) => {
      if (e.type !== 'approvalDone' || e.workspaceId !== workspaceId) return;
      api.workspaces
        .get(workspaceId)
        .then((ws) => setWorkspace((cur) => (cur?.id === ws.id ? ws : cur)))
        .catch(() => undefined);
    });
  }, [workspaceId]);

  const run = (fn: () => Promise<unknown>) => () => void fn().catch(fail);
  const updateBoard = useCallback((update: (b: Board) => Board) => setBoard((b) => (b ? update(b) : b)), []);

  if (!workspace || !board) {
    return (
      <div className="flex h-full flex-col">
        <div className="drag h-[var(--titlebar-h)] border-b border-hairline bg-s0" />
        <div className="flex flex-1 items-center justify-center text-fg-3">{error ?? 'Opening…'}</div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <TitleBar
        platform={api.platform}
        workspaces={workspaces}
        workspace={workspace}
        boardId={board.id}
        railOpen={railOpen}
        storeRoot={root}
        onToggleRail={() => setRailOpen((o) => !o)}
        onSelectWorkspace={(id) => run(() => openWorkspace(id))()}
        onCreateWorkspace={(name) =>
          run(async () => {
            const ws = await api.workspaces.create(name);
            await refreshList();
            await openBoard(ws);
          })()
        }
        onOpenFolder={run(async () => {
          const ws = await api.workspaces.openFolder();
          if (!ws) return;
          await refreshList();
          await openBoard(ws, readLast().boards?.[ws.id]);
        })}
        onSetAutoApproveShell={(on) =>
          run(async () => {
            setWorkspace(await api.workspaces.setAutoApproveShell(workspace.id, on));
          })()
        }
        onRenameWorkspace={(name) =>
          run(async () => {
            setWorkspace(await api.workspaces.rename(workspace.id, name));
            await refreshList();
          })()
        }
        onRemoveWorkspace={run(async () => {
          await api.workspaces.remove(workspace.id);
          const list = await api.workspaces.list();
          setWorkspaces(list);
          await openWorkspace(list[0].id);
        })}
        onSelectBoard={(id) => run(() => openBoard(workspace, id))()}
        onShowPlan={(boardId, planId) =>
          run(async () => {
            if (boardId !== board.id) await openBoard(workspace, boardId);
            // Let the board mount before asking it to scroll.
            setTimeout(() => revealArtifact(planId), boardId === board.id ? 0 : 250);
          })()
        }
        onCreateBoard={run(async () => {
          const b = await api.boards.create(workspace.id, `Board ${workspace.boards.length + 1}`);
          const ws = await api.workspaces.get(workspace.id);
          await refreshList();
          await openBoard(ws, b.id);
        })}
        onRenameBoard={(id, name) =>
          run(async () => {
            const b = await api.boards.rename(workspace.id, id, name);
            setWorkspace(await api.workspaces.get(workspace.id));
            if (id === board.id) setBoard(b);
          })()
        }
        onRemoveBoard={(id) =>
          run(async () => {
            const ws = await api.boards.remove(workspace.id, id);
            await refreshList();
            if (id === board.id) await openBoard(ws);
            else setWorkspace(ws);
          })()
        }
      />

      <div className="flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1">
          <BoardView
            key={`${workspace.id}/${board.id}`}
            workspaceId={workspace.id}
            hasFolder={!!workspace.folder}
            board={board}
            onBoardChange={updateBoard}
            onError={fail}
            onSelectionChange={setSelection}
          />
          {error && (
            <div className="absolute left-1/2 top-4 z-40 flex max-w-lg -translate-x-1/2 items-start gap-2 rounded-lg border border-danger/40 bg-s3 px-3 py-2 text-[12.5px] text-fg shadow-xl shadow-black/40">
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" />
              <span className="select-text">{error}</span>
              <button className="ml-1 text-fg-3 hover:text-fg" onClick={() => setError(null)} aria-label="Dismiss">
                <X size={14} />
              </button>
            </div>
          )}
        </main>
        {railOpen && (
          <ConversationRail
            workspaceId={workspace.id}
            boardId={board.id}
            boardName={board.name}
            selection={selection}
            boardRefs={boardRefs}
            onCollapse={() => setRailOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
