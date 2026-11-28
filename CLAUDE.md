## Project Context

Tandem is a canvas-first workspace where one person and an AI build things together. Instead of long text replies, the AI answers with live, interactive HTML/CSS/JS artifacts placed on the canvas, while a slim conversation panel is used to set direction. Canvas tools let the user pin notes to specific sections, review and execute plans, and organize work into workspaces. It is a sibling to Sai, the team's AI-first IDE.

## Goals

- Canvas-first UI where the AI's output is live, interactive HTML/CSS/JS/Markdown artifacts rather than walls of text
- Slim side conversation for high-level direction and back-and-forth with the AI
- Anchored notes: pin feedback to a specific section of an artifact so the AI can act on it
- Plan workflow: the AI proposes a plan on the canvas and the user can review and execute it
- Workspaces to group canvases, artifacts and conversations per project
- Run each artifact in an isolated sandbox so it's usable immediately and safely

## Out of scope

- Multi-person real-time collaboration (the collaboration is one user plus the AI)
- A chat app centered on long text responses
- Replacing Sai

## Suggested stack

- **Sandboxed iframes** — Safely run AI-generated HTML/CSS/JS artifacts on the canvas
