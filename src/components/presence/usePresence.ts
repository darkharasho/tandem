import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Frame } from '../../../shared/types';
import { EMPTY_PRESENCE, cursorPoint, followFrame, reducePresence, resumeFollowing, userMoved, type Presence } from '../../lib/presence';
import type { CanvasControls } from '../BoardCanvas';

const api = window.tandem;
/** How long the cursor stays after the AI finishes, before it fades. */
const LINGER_MS = 3000;

export interface PresenceView {
  presence: Presence;
  /** Where the cursor is (world), or null when it isn't shown. */
  point: { x: number; y: number } | null;
  /** False once the session has ended and the cursor is fading out. */
  live: boolean;
  userMoved(): void;
  resume(): void;
}

/**
 * The AI's presence on this board: drafts, cursor and follow. `find` returns
 * the current frame of an artifact, item or draft by id.
 */
export function usePresence(
  workspaceId: string,
  boardId: string,
  controls: RefObject<CanvasControls | null>,
  find: (id: string) => Frame | undefined,
): PresenceView {
  const [presence, setPresence] = useState<Presence>(EMPTY_PRESENCE);
  useEffect(
    () =>
      api.agent.onEvent((e) => {
        if (e.workspaceId !== workspaceId || e.boardId !== boardId) return;
        setPresence((p) => reducePresence(p, e));
      }),
    [workspaceId, boardId],
  );

  // The cursor stays where it last was when the AI has nowhere in particular to be.
  const last = useRef<{ x: number; y: number } | null>(null);
  const target = cursorPoint(presence, find);
  if (target) last.current = target;
  else if (presence.active && !last.current) last.current = controls.current?.worldCenter() ?? null;

  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (presence.active) {
      setShown(true);
      return;
    }
    const t = setTimeout(() => {
      setShown(false);
      last.current = null;
    }, LINGER_MS);
    return () => clearTimeout(t);
  }, [presence.active]);

  const point = presence.active || shown ? last.current : null;

  // Keep the AI's work in view while following (no-op while it's already visible).
  const follow = presence.active && presence.following ? followFrame(presence, find) : null;
  const followKey = follow ? `${follow.x},${follow.y},${follow.w},${follow.h}` : '';
  useEffect(() => {
    if (!follow) return;
    controls.current?.reveal(follow);
  }, [followKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const onUserMoved = useCallback(() => setPresence((p) => (p.active ? userMoved(p) : p)), []);
  const resume = useCallback(() => setPresence(resumeFollowing), []);
  return { presence, point, live: presence.active, userMoved: onUserMoved, resume };
}
