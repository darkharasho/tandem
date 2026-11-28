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
        vite: { build: { rollupOptions: { external: ['electron'] } } },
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
