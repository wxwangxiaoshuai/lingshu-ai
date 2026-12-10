import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { ADMIN_DEV_PORTAL_HOST, portalDevHostPlugin } from './dev-portal-host';

export default defineConfig({
  plugins: [portalDevHostPlugin(ADMIN_DEV_PORTAL_HOST), react(), tailwindcss()],
  server: {
    host: true,
    port: 5174,
    strictPort: true,
    allowedHosts: [ADMIN_DEV_PORTAL_HOST, 'localhost', '127.0.0.1'],
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
      },
    },
  },
});
