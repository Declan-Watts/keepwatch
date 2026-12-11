import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // The static demo on GitHub Pages lives under /keepwatch/; everything else serves from the root.
  base: process.env.VITE_BASE ?? '/',
  plugins: [react(), tailwindcss()],
  server: {
    host: '0.0.0.0',
    port: 8763,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8762',
        changeOrigin: true,
      },
      '/mcp': {
        target: 'http://127.0.0.1:8762',
        changeOrigin: true,
      },
    },
  },
});
