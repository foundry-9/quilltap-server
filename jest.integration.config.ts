import type { Config } from 'jest'
import nextJest from 'next/jest.js'

// Pin the timezone before Jest forks its workers, for the same reason the unit
// config does — see the note in jest.config.ts.
process.env.TZ = 'UTC'

const createJestConfig = nextJest({
  // Provide the path to your Next.js app to load next.config.js and .env files in your test environment
  dir: './',
})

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
  // Add more setup options before each test is run
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts', '<rootDir>/jest.integration.setup.ts'],
  moduleNameMapper: {
    // The repository locator → a shim that re-exports it from the factory, so
    // a test's factory mock drives the document-store and vault modules too
    // (docs/developer/TESTING_GUIDE.md). Before the catch-all `@/` rule: Jest
    // takes the first pattern that matches. next/jest's SWC transform rewrites
    // an `import … from '@/lib/repositories/locator'` to a relative path
    // (`../repositories/locator`, `../../repositories/locator`) before Jest
    // resolves it, so those forms are matched too. Not matched, and so the
    // real module: the factory's own `./locator` and the locator test's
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
    '^openid-client$': '<rootDir>/__mocks__/openid-client.ts',
    '^openai$': '<rootDir>/__mocks__/openai.ts',
    '^@anthropic-ai/sdk$': '<rootDir>/__mocks__/@anthropic-ai/sdk.ts',
  },
  // Any `*.integration.test.*` belongs here wherever it sits, colocated under
  // lib/ included; the unit config ignores the same pattern, so each suite has
  // exactly one owner.
  testMatch: [
    '**/__tests__/integration/**/*.test.{js,jsx,ts,tsx}',
    '**/*.integration.test.{js,jsx,ts,tsx}',
  ],
  testPathIgnorePatterns: [
    '/node_modules/',
    '/.next/',
    // The server's build output (vite build --app).
    '<rootDir>/dist/',
    // Claude Code agent worktrees are full repo checkouts; their copies of the
    // suites must not run here. Skipped when jest itself runs inside a worktree.
    ...(isAgentWorktree ? [] : ['/\\.claude/']),
    // The 5.0 port's donor checkout (scripts/fetch-donor.sh); deleted at cutover (C3).
    '/\\.donor/',
    // The Angular app (5.0 port): its specs run under Vitest through `ng test` (npm run test:web).
    '<rootDir>/web/',
  ],
  modulePathIgnorePatterns: [
    '/.next/',
    '<rootDir>/dist/',
    // Keeps worktree copies of packages/* and plugins/* out of the Haste map.
    ...(isAgentWorktree ? [] : ['/\\.claude/']),
    // The 5.0 port's donor checkout (scripts/fetch-donor.sh); deleted at cutover (C3).
    '/\\.donor/',
  ],
  // Integration tests may take longer
  testTimeout: 30000,
}

// createJestConfig is exported this way to ensure that next/jest can load the Next.js config which is async
export default createJestConfig(config)
