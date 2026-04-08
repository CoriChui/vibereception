import { defineConfig } from 'vite';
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
  server: {
    port: 4731,
    allowedHosts: true,
    // HMR over ngrok: client connects via WSS to the public domain
    hmr: {
      protocol: 'wss',
      host: 'uncupped-unmagnetised-ervin.ngrok-free.dev',
      clientPort: 443,
    },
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
