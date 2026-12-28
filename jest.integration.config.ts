import type { Config } from 'jest'

// Pin the timezone before Jest forks its workers, for the same reason the unit
// config does — see the note in jest.config.ts.
process.env.TZ = 'UTC'

// Same reasoning as the unit config: inside a Claude Code agent worktree every
// path contains "/.claude/", so the worktree-exclusion patterns below would
// ignore the whole tree. They exist only to keep the main checkout from picking
// up worktree copies.
const isAgentWorktree = process.cwd().includes('/.claude/worktrees/')

// Jest configuration for integration tests
const config: Config = {
  coverageProvider: 'v8',
  testEnvironment: 'node', // Integration tests should use node environment
  // Same globalSetup as the unit config: arms the V8 Sparkplug segfault guard
  // (nodejs/node#62393 — see the note in jest.global-setup.js) and heals a
  // stale native SQLCipher binding before the real-binding suites load it.
  globalSetup: '<rootDir>/jest.global-setup.js',
  // Removes the templates the run's workers built for real test instances.
  globalTeardown: '<rootDir>/jest.global-teardown.js',
  // Add more setup options before each test is run
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts', '<rootDir>/jest.integration.setup.ts'],
  // The same compiler as the unit config's (@swc/jest with .swcrc).
  transform: {
    '^.+\\.(js|ts|mjs)$': '@swc/jest',
  },
  // hono is ESM-only since 5, and @hono/node-server's CommonJS build requires
  // it, so it must be transformed (as in jest.config.ts).
  transformIgnorePatterns: ['node_modules/(?!hono/)'],
  moduleNameMapper: {
    // The repository locator → a shim that re-exports it from the factory, so
    // a test's factory mock drives the document-store and vault modules too
    // (docs/developer/TESTING_GUIDE.md). Before the catch-all `@/` rule: Jest
    // takes the first pattern that matches. The transform leaves an `@/` path
    // as written; a relative `../repositories/locator` or
    // `./repositories/locator` is matched too. Not matched, and so the real
    // module: the factory's own `./locator` and the locator test's
    // `../../../../lib/repositories/locator`.
    '^(?:@/lib/|\\./|(?:\\.\\./)+)repositories/locator$': '<rootDir>/__mocks__/repositories-locator.ts',
    '^@/(.*)$': '<rootDir>/$1',
    // The host imports the plugin SDK's contract from source (jest.config.ts).
    '^@quilltap/plugin-sdk$': '<rootDir>/packages/plugin-sdk/src/index.ts',
    // The integration suites want the real SQLite driver throughout (#572).
    // The CLI falls back to a bare `better-sqlite3` where its own
    // node_modules is not installed (CI). The mapping gives that name one
    // module id wherever it is required from, so jest.integration.setup.ts
    // can turn off the root `__mocks__` stand-in for it.
    '^better-sqlite3$': '<rootDir>/node_modules/better-sqlite3',
    '^openai$': '<rootDir>/__mocks__/openai.ts',
    '^@anthropic-ai/sdk$': '<rootDir>/__mocks__/@anthropic-ai/sdk.ts',
  },
  // Any `*.integration.test.*` belongs here wherever it sits, colocated under
  // lib/ included; the unit config ignores the same pattern, so each suite has
  // exactly one owner.
  testMatch: [
    '**/__tests__/integration/**/*.test.{js,ts}',
    '**/*.integration.test.{js,ts}',
  ],
  testPathIgnorePatterns: [
    '/node_modules/',
    // Leftovers of the 5.0 port that a checkout may still hold: the donor repository and a Next.js build.
    '/\\.donor/',
    '/\\.next/',
    // The server's build output (vite build --app).
    '<rootDir>/dist/',
    // Claude Code agent worktrees are full repo checkouts; their copies of the
    // suites must not run here. Skipped when jest itself runs inside a worktree.
    ...(isAgentWorktree ? [] : ['/\\.claude/']),
    // The Angular app: its specs run under Vitest through `ng test` (npm run test:web).
    '<rootDir>/web/',
  ],
  watchPathIgnorePatterns: ['/\\.donor/', '/\\.next/'],
  modulePathIgnorePatterns: [
    '<rootDir>/dist/',
    // As above.
    '/\\.donor/',
    '/\\.next/',
    // Keeps worktree copies of packages/* and plugins/* out of the Haste map.
    ...(isAgentWorktree ? [] : ['/\\.claude/']),
  ],
  // Integration tests may take longer
  testTimeout: 30000,
}

export default config
