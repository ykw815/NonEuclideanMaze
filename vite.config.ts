import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { roomsApiPlugin } from './vite-plugins/roomsApi';

export default defineConfig({
  root: '.',
  publicDir: 'asset',
  plugins: [
    roomsApiPlugin('/api/rooms', './rooms'),
    roomsApiPlugin('/api/rooms3d', './rooms3d'),
  ],
  server: {
    port: 5173,
    open: false,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        landing: resolve(__dirname, 'index.html'),
        about: resolve(__dirname, 'about.html'),
        render2d: resolve(__dirname, '2d.html'),
        render3d: resolve(__dirname, '3d.html'),
        editor: resolve(__dirname, 'editor.html'),
        editor3d: resolve(__dirname, 'editor3d.html'),
      },
    },
  },
});
