import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// 仅 vite dev 生效，绝不进入生产构建产物；Feature 997 切换 Cookie Session 后移除
const disableDevHeaders = process.env.VITE_DISABLE_DEV_ADMIN_HEADERS === 'true';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5174,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        headers: disableDevHeaders
          ? undefined
          : {
              'x-tenant-id': 'tn_platform',
              'x-user-id': 'usr_admin_dev',
              'x-user-role': 'platform_admin',
            },
      },
    },
  },
});
