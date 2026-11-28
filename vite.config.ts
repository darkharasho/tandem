import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import electron from 'vite-plugin-electron';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    electron([
      {
        entry: 'electron/main.ts',
        onstart(args) {
          args.startup(['.', '--no-sandbox']);
        },
        // Runtime dependencies, not bundled: the agent SDK locates its platform's Claude Code binary from its own package dir, and electron-updater is CommonJS with its own dependencies.
        vite: { build: { rollupOptions: { external: ['electron', '@anthropic-ai/claude-agent-sdk', 'electron-updater'] } } },
      },
      {
        entry: 'electron/preload.ts',
        onstart(args) {
          args.reload();
        },
        vite: {
          // Sandboxed preloads must be CommonJS. Library mode would otherwise
          // pick ESM from package.json "type": "module".
          build: {
            lib: { entry: 'electron/preload.ts', formats: ['cjs'], fileName: () => 'preload.cjs' },
            rollupOptions: { external: ['electron'] },
          },
        },
      },
    ]),
  ],
});
