import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@magic-tcg/engine': r('./packages/engine/src/index.ts'),
      '@magic-tcg/cards': r('./packages/cards/src/index.ts'),
      '@magic-tcg/protocol': r('./packages/protocol/src/index.ts'),
      '@magic-tcg/server': r('./packages/server/src/server.ts'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    testTimeout: 120000,
  },
});
