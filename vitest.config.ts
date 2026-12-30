import path from 'path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [
    react({
      babel: {
        plugins: ['babel-plugin-react-compiler'],
      },
    }),
  ],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // The longest dialog tests take under a second here but several on a slow CI
    // runner, where the default of 5 s once failed a release.
    testTimeout: 15_000,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: [
      'node_modules',
      'dist',
      'src-tauri',
      '.git',
      '.cache',
      'build',
    ],
    coverage: {
      provider: 'v8',
      // Per-area thresholds set at-or-just-below the **current measured
      // baseline**, so CI passes today and the numbers act as a ratchet:
      // a PR that regresses coverage in any of these areas will fail.
      //
      // Bump the numbers up (never down) when measured coverage improves,
      // so we never lose ground.  Audit `npx vitest --coverage --run`
      // periodically to see how much headroom each tier has.
      //
      // Tiers, by stake-per-bug:
      //   • vfx/lib (pure math, hit-test, persistence diff) — silent-
      //     failure surfaces; canvas-side regressions surface as NaN
      //     coordinates with no log line.  Keep this band tight.
      //   • vfx/store / shared/stores — state-machine reducers; undo/
      //     redo bugs are easy to ship and hard to detect after the fact.
      //   • vfx/tools — mostly descriptor metadata declarations; the
      //     drawer + selection bodies need a canvas to exercise.
      //   • everything else — UI / dialogs / glue that's pending real
      //     test investment; the floor stops new files shipping at 0%.
      thresholds: {
        lines: 35,
        functions: 35,
        branches: 30,
        'src/features/vfx/lib/**': { lines: 90, branches: 85 },
        'src/shared/stores/vfxStore.ts': { lines: 70, branches: 65 },
        'src/features/vfx/tools/**': { lines: 20 },
        'src/lib/**': { lines: 20 },
        'src/shared/stores/**': { lines: 40 },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
