import { defineConfig } from '@playwright/test';

/**
 * Layout e2e — the real-browser counterpart to web/tests/layout-contracts
 * (jsdom has no layout engine, so height-chain regressions are invisible
 * there). The spec mocks every /api route, so no daemon is needed; the web
 * server below serves this worktree on a port of its own (5199), never
 * interfering with a dev server on the usual 5173.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: process.env.CI === 'true',
  retries: process.env.CI === 'true' ? 2 : 0,
  reporter: process.env.CI === 'true' ? 'github' : 'list',
  use: {
    baseURL: 'http://localhost:5199',
    // Portrait phone: the bottom navigation bar branch (the rail needs ≥840px
    // wide or landscape ≥600px — the rail test widens its own viewport).
    viewport: { width: 430, height: 932 },
  },
  webServer: {
    command: 'npm run dev -- --port 5199 --strictPort',
    url: 'http://localhost:5199',
    // Locally: reuse a test server someone left running; in CI: always fresh.
    reuseExistingServer: process.env.CI !== 'true',
    stdout: 'ignore',
    stderr: 'pipe',
  },
});