import react from '@vitejs/plugin-react';
import { renderToString } from 'react-dom/server';
import { createElement } from 'react';
import { App } from './src/App';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { injectMerchantOrigin, resolveMerchantAppOrigin } from './src/merchant-links';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

/**
 * 官网构建期商家端原点注入插件：
 * - configResolved 阶段立即校验 VITE_MERCHANT_APP_ORIGIN，非法配置 Fail-Fast；
 * - transformIndexHtml 替换自定义占位符 __MERCHANT_APP_ORIGIN__，彻底避开 Vite 内置 %VITE_*% 替换冲突。
 */
function merchantOriginPlugin(): Plugin {
  let resolvedOrigin = resolveMerchantAppOrigin();
  return {
    name: 'lingshu-website-merchant-origin',
    configResolved(config) {
      const env = loadEnv(config.mode, config.root, 'VITE_');
      const raw = process.env.VITE_MERCHANT_APP_ORIGIN ?? env.VITE_MERCHANT_APP_ORIGIN;
      resolvedOrigin = resolveMerchantAppOrigin(raw);
    },
    transformIndexHtml(html) {
      const markup = renderToString(createElement(App, { origin: resolvedOrigin }));
      return injectMerchantOrigin(html, resolvedOrigin).replace('<!--website-->', () => markup);
    },
  };
}

export default defineConfig({
  plugins: [react(), merchantOriginPlugin()],
  server: {
    host: true,
    port: 5175,
    strictPort: true,
    fs: {
      // 允许开发服务器读取 @lingshu/ui 自托管字体目录
      allow: [repoRoot],
    },
  },
  preview: {
    host: true,
    port: 4175,
    strictPort: true,
  },
});
