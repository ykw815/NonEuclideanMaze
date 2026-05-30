import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { roomsApiPlugin } from './vite-plugins/roomsApi';
import { staticRoomsPlugin } from './vite-plugins/staticRooms';

export default defineConfig({
  base: './',
  root: '.',
  publicDir: 'asset',
  plugins: [
    roomsApiPlugin('/api/rooms', './rooms'),
    roomsApiPlugin('/api/rooms3d', './rooms3d'),
    staticRoomsPlugin([
      { src: './rooms', dest: 'rooms' },
      { src: './rooms3d', dest: 'rooms3d' },
    ]),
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
