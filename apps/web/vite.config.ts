process.env.TZ = 'UTC';

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@receptionist/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
    environmentOptions: {
      jsdom: {
        url: 'http://localhost',
      },
    },
  },
  server: {
    port: 4731,
    allowedHosts: true,
    // HMR connects directly to localhost (tunnel is for webhooks only)
    hmr: true,
    proxy: {
      '/api': {
        target: 'http://localhost:4730',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
  },
});
