import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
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
