import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { MERCHANT_DEV_PORTAL_HOST, portalDevHostPlugin } from './dev-portal-host';

export default defineConfig({
  plugins: [portalDevHostPlugin(MERCHANT_DEV_PORTAL_HOST), react(), tailwindcss()],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    allowedHosts: [MERCHANT_DEV_PORTAL_HOST, 'localhost', '127.0.0.1'],
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '^/WW_verify_': 'http://127.0.0.1:3000',
    },
  },
});
