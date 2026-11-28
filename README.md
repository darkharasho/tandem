# tandem

Tandem is a canvas-first workspace where one person and an AI build things together. Instead of long text replies, the AI answers with live, interactive HTML/CSS/JS artifacts placed on the canvas, while a slim conversation panel is used to set direction. Canvas tools let the user pin notes to specific sections, review and execute plans, and organize work into workspaces. It is a sibling to Sai, the team's AI-first IDE.

## Development

```bash
npm install
npm run dev        # Vite + Electron with hot reload
npm test           # vitest (capped at 2 workers)
npm run typecheck
npm run build
```

Workspaces are plain files in `~/Documents/Tandem` (override with `TANDEM_WORKSPACES=/some/dir`):

```
<workspace-id>/workspace.json          name, timestamps, ordered board list
<workspace-id>/boards/<id>/board.json  viewport, artifacts, notes
.trash/                                deleted workspaces and boards
```

Layout: `electron/` is the main process (`services/workspaceStore.ts` owns all file access), `electron/preload.ts` exposes `window.tandem`, `shared/types.ts` holds the data model, `src/` is the React renderer.
