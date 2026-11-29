import { useCanvasZoom } from '../BoardCanvas';
import { AI_COLOR, bubbleTail } from '../../lib/presence';

interface Props {
  point: { x: number; y: number };
  label: string | null;
  bubble: string;
  /** Fading out after the AI finished. */
  fading: boolean;
}

/** The AI's cursor on the board: drawn at a constant screen size, gliding between spots. */
export function AiCursor({ point, label, bubble, fading }: Props) {
  const zoom = useCanvasZoom();
  const thinking = label === 'Thinking';
  const said = bubbleTail(bubble);
  return (
    <div
      className="pointer-events-none absolute left-0 top-0"
      style={{
        transform: `translate(${point.x}px, ${point.y}px)`,
        transition: 'transform 400ms cubic-bezier(0.22, 1, 0.36, 1), opacity 600ms',
        opacity: fading ? 0 : 1,
        zIndex: 200000,
      }}
      aria-hidden
    >
      <div className="origin-top-left" style={{ transform: `scale(${1 / zoom})` }}>
        <svg width="22" height="24" viewBox="0 0 22 24" className={thinking ? 'animate-pulse' : undefined} style={{ filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.45))' }}>
          {/* A rounded wedge, not the OS arrow, so it never reads as the user's pointer. */}
          <path d="M2 2 L20 9 Q21 9.6 20 10.3 L12.5 13 L9.6 21 Q9 22.2 8.3 21 Z" fill={AI_COLOR} stroke="#14171c" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
        <div className="ml-4 -mt-1 flex max-w-[280px] flex-col items-start gap-1">
          <div
            className="whitespace-nowrap rounded-full px-2.5 py-1 text-[11.5px] font-medium text-[#14171c] shadow-lg"
            style={{ background: AI_COLOR }}
          >
            {label ? `${label}…` : 'Tandem'}
          </div>
          {said && (
            <div className="rounded-lg rounded-tl-sm border border-white/10 bg-s3/95 px-2.5 py-1.5 text-[12px] leading-snug text-fg shadow-xl shadow-black/40">
              {said}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
