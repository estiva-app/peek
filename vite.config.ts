import { defineConfig } from 'vitest/config'
import { savedScreenScript } from '@estiva-app/platform/saved-screen'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { execSync } from 'node:child_process'
import { SAVED_PAGE } from './src/lib/savedPageNames'

/**
 * The commit a bundle is built from, for its error reports (PROD-2): CI's
 * `GITHUB_SHA`, or this checkout's HEAD. Sentry names an error new or back by it.
 */
function release(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA
  try {
    return execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

const RELEASE = release()

/**
 * `/version.json` names the commit this bundle is built from, so a check after
 * a deploy (`/land`, the smoke test) knows it is looking at the new build and
 * not the old one. deploy/nginx.conf serves it uncached.
 */
function versionFile(): Plugin {
  return {
    name: 'version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: `${JSON.stringify({ app: 'peek', commit: RELEASE })}\n`,
      })
    },
  }
}

/** The script that shows Desk or Topics as last seen, before the app has loaded (`src/lib/savedPage.ts`). */
function savedPageInPage(): Plugin {
  return {
    name: 'saved-page',
    transformIndexHtml: () => [{ tag: 'script', children: savedScreenScript(SAVED_PAGE), injectTo: 'body' }],
  }
}

/**
 * `react` is deduped because @estiva-app/ui declares it a peer: two copies in
 * one tree is the "invalid hook call" crash, and it appears at runtime rather
 * than at build time.
 *
 * There is no `fs.allow` entry for the package any more — it installs from npm
 * into node_modules like anything else. It used to be a `file:` link to a
 * sibling directory, which resolved outside this repo and therefore existed on
 * exactly one machine.
 */
// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), versionFile(), savedPageInPage()],
  define: {
    'import.meta.env.VITE_PEEK_RELEASE': JSON.stringify(RELEASE),
  },
  /**
   * Source maps are served beside the bundle so Sentry can turn a report's
   * frames into readable code (PROD-2). The repo is public, so they show
   * nothing new; a browser fetches one only when its devtools are open.
   */
  build: {
    sourcemap: true,
    // The signed-out page is a page of its own: it starts none of the app (LEAFO-12).
    rollupOptions: { input: { main: 'index.html', signedOut: 'signed-out.html' } },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
    dedupe: ['react', 'react-dom'],
  },
  server: {
    fs: {
      allow: [__dirname],
    },
  },
  /**
   * Two projects, split by extension (PER-14). Setting up jsdom was the largest
   * single cost in the suite, and a `.test.ts` file mostly has no DOM to test,
   * so it runs under node. A `.test.ts` file that does need the DOM says so with
   * a `// @vitest-environment jsdom` header.
   */
  test: {
    globals: true,
    setupFiles: './src/test-setup.ts',
    /**
     * A run on a box other sessions are testing on gets a fraction of a core
     * per worker: at load 20–60 the 5 s default failed up to 74 screen tests,
     * each passing alone. 30 s held at load 24–40 (2164b3d5). Locally a run
     * also takes 4 workers, not every core, so two sessions testing at once
     * do not starve each other; CI has its runner to itself.
     */
    testTimeout: 30_000,
    hookTimeout: 30_000,
    maxWorkers: process.env.CI ? undefined : 4,
    projects: [
      {
        extends: true,
        test: { name: 'dom', environment: 'jsdom', include: ['**/*.test.tsx'] },
      },
      {
        extends: true,
        test: { name: 'node', environment: 'node', include: ['**/*.test.ts'] },
      },
    ],
  },
})
