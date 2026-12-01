import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  root: 'ui-preview',
  plugins: [react(), tailwindcss()],
  build: { outDir: '../dist-ui-preview', emptyOutDir: true },
});
