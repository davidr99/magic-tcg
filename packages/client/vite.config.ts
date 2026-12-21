import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const serverPort = Number(process.env.PORT ?? 3000);

// MTCG_LIGHT=1 builds with only the curated card art (fast; used for the Android app bundle).
const light = process.env.MTCG_LIGHT === '1';

export default defineConfig({
  // Relative asset URLs so the build works under any sub-path behind a reverse proxy.
  base: './',
  ...(light ? { publicDir: r('./public-light') } : {}),
  resolve: {
    alias: {
      '@magic-tcg/engine': r('../engine/src/index.ts'),
      '@magic-tcg/cards': r('../cards/src/index.ts'),
      '@magic-tcg/protocol': r('../protocol/src/index.ts'),
    },
  },
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  plugins: [{
    name: 'mtg-dev-server-meta',
    apply: 'serve',
    transformIndexHtml(html: string) {
      return html.replace('<head>', '<head><meta name="mtg-server" content="1">');
    },
  }],
  server: {
    port: 5173,
    proxy: {
      '/ws': { target: `ws://localhost:${serverPort}`, ws: true },
      '/img': { target: `http://localhost:${serverPort}` },
    },
  },
  // The complete ~34k-card catalogue is bundled for offline browsing, so the single JS chunk is large.
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 30000 },
});
