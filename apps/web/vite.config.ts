import { readFileSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // The static demo on GitHub Pages lives under /keepwatch/; everything else serves from the root.
  base: process.env.VITE_BASE ?? '/',
  plugins: [
    react(),
    tailwindcss(),
    process.env.VITE_DEMO === '1' && {
      name: 'keepwatch-demo-preview',
      apply: 'build',
      buildStart() {
        this.emitFile({
          type: 'asset',
          fileName: 'social-preview.png',
          source: readFileSync(new URL('../../brand/social-preview.png', import.meta.url)),
        });
      },
      transformIndexHtml(html) {
        const title = 'Keepwatch · Interactive home lab demo';
        const description = 'Explore a sample lab, simulate a disk failure and check which machines have backups.';
        return html.replace(
          '<title>Keepwatch</title>',
          `<title>${title}</title>
    <meta name="description" content="${description}" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:type" content="website" />
    <meta property="og:image" content="https://declan-watts.github.io/keepwatch/social-preview.png" />
    <meta property="og:image:alt" content="Hoot watching over the hills of the Keepwatch home lab" />
    <meta name="twitter:card" content="summary_large_image" />`,
        );
      },
    },
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks: { react: ['react', 'react-dom/client', 'react-router-dom'] },
      },
    },
  },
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
