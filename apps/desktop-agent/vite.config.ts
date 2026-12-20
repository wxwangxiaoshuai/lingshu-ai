import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

/** Electron 渲染进程构建配置：输出至 dist/renderer，采用相对路径 base 以兼容 file:// 加载 */
export default defineConfig({
  root: path.join(currentDir, 'src/renderer'),
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.join(currentDir, 'dist/renderer'),
    emptyOutDir: true,
  },
});
