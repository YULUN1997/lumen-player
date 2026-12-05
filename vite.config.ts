import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base: './' 让构建产物可以部署在任意子路径下（例如 https://example.com/player/）
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: ['safari14', 'chrome90', 'firefox90', 'edge90'],
    chunkSizeWarningLimit: 800,
  },
  server: { host: true, port: 5173 },
});
