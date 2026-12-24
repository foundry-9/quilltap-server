import type { Config } from 'jest'

// Pin the timezone for the whole suite. Anything rendered with `toLocaleString`
// /`toLocaleDateString` (the Almanack's date stamps, for one) formats in the
// ambient zone, so a snapshot recorded on a developer's machine fails on the
// UTC CI runner. Setting TZ inside a test file is too late: ICU resolves and
// caches the default zone the first time a locale-aware formatter runs in the
// worker process, so a `beforeAll` pin silently does nothing. Setting it here —
// before Jest forks its workers — is what actually takes.
process.env.TZ = 'UTC'

// When jest runs INSIDE a Claude Code agent worktree (a full checkout under
// .claude/worktrees/), every file's absolute path contains "/.claude/", so the
// worktree-exclusion patterns below would ignore the entire test tree. The
// patterns exist to keep the MAIN checkout from picking up worktree copies —
// they don't apply when the rootDir itself is a worktree.
const isAgentWorktree = process.cwd().includes('/.claude/worktrees/')

const jestConfig: Config = {
  // Tests run in node. One that needs a DOM (a module that reads `window` or
  // `document`) says so with a `@jest-environment jsdom` docblock.
  testEnvironment: 'node',
  testMatch: ['**/*.test.{js,ts}'],
  // Runs once before the whole suite: arms the V8 Sparkplug segfault guard
  // (nodejs/node#62393 — see the note in jest.global-setup.js).
  globalSetup: '<rootDir>/jest.global-setup.js',
  // Add more setup options before each test is run
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  // @swc/jest compiles with the repository's .swcrc and adds jest.mock
  // hoisting. No .env file is loaded: jest.setup.ts sets what tests need.
  transform: {
    '^.+\\.(js|ts|mjs)$': '@swc/jest',
  },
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
    // The plugin SDK is exercised at its source, not through the published
    // copy in node_modules: `packages/` is where a change lands first, and the
    // publish that installs it necessarily comes later. Without this the suite
    // tests the previous release of the SDK while asserting on this one's
    // plugins.
    // @quilltap/plugin-sdk: the host imports the contract (`.`) and nothing
    // else; the SDK's own tests reach the other three entries. Each entry maps
    // to its source, so the contract has one copy in a test process.
    '^@quilltap/plugin-sdk$': '<rootDir>/packages/plugin-sdk/src/index.ts',
    '^@quilltap/plugin-sdk/runtime$': '<rootDir>/packages/plugin-sdk/src/runtime/index.ts',
    '^@quilltap/plugin-sdk/openai-compatible$': '<rootDir>/packages/plugin-sdk/src/openai-compatible.ts',
    '^@quilltap/plugin-sdk/testing$': '<rootDir>/packages/plugin-sdk/src/testing/index.ts',
    '^openid-client$': '<rootDir>/__mocks__/openid-client.ts',
    '^better-sqlite3$': '<rootDir>/__mocks__/better-sqlite3.ts',
    '^better-sqlite3-multiple-ciphers$': '<rootDir>/__mocks__/better-sqlite3.ts',

    '^openai$': '<rootDir>/__mocks__/openai.ts',
    '^@anthropic-ai/sdk$': '<rootDir>/__mocks__/@anthropic-ai/sdk.ts',
    '^arctic$': '<rootDir>/__mocks__/arctic.ts',
    '^jose$': '<rootDir>/__mocks__/jose.ts',
  },
  // Lexical went ESM-only in 0.51, and fontkit and five of its dependencies
  // in fontkit 3; all must be transformed. So must @angular/compiler, whose
  // template parser the Angular gates' self-tests call (__tests__/unit/web-gates/).
  // And hono, ESM-only since 5: @hono/node-server's CommonJS build requires it.
  transformIgnorePatterns: [
    'node_modules/(?!(@angular/compiler|hono|jose|lexical|@lexical/[^/]+|@preact/signals-core|fontkit|restructure|unicode-trie|unicode-properties|dfa|brotli)/)',
  ],
  testPathIgnorePatterns: [
    '/node_modules/',
    // Leftovers of the 5.0 port that a checkout may still hold: the donor repository and a Next.js build.
    '/\\.donor/',
    '/\\.next/',
    // The server's build output (vite build --app) and the Angular app's (ng build).
    '<rootDir>/dist/',
    String.raw`\.integration\.test\.[jt]s$`,
    // Claude Code agent worktrees are full repo checkouts; their duplicated
    // test files must not be picked up (and their packages/plugins would
    // collide in the Haste map — see modulePathIgnorePatterns below).
    // Skipped when jest itself runs inside a worktree (see isAgentWorktree).
    ...(isAgentWorktree ? [] : ['/\\.claude/']),
    '/__tests__/integration/',
    // The Angular app: its specs run under Vitest through `ng test` (npm run test:web).
    '<rootDir>/web/',
  ],
  watchPathIgnorePatterns: ['/\\.donor/', '/\\.next/'],
  modulePathIgnorePatterns: [
    '<rootDir>/dist/',
    // As above.
    '/\\.donor/',
    '/\\.next/',
    // Exclude Claude Code agent worktrees so their copies of packages/* and
    // plugins/* don't register as duplicate Haste modules ("looked up in the
    // Haste module map ... several different files") and break unrelated suites.
    // Skipped when jest itself runs inside a worktree (a worktree contains no
    // nested worktrees, so there is nothing to exclude — and the pattern would
    // otherwise ignore the whole rootDir).
    ...(isAgentWorktree ? [] : ['/\\.claude/']),
  ],
  // Jest's default leaves one core idle (cores − 1). The parent does little
  // but hand out files, so on a 4-core CI runner that idles a quarter of the
  // machine: using every core cut the suite's wall time by about 15%.
  maxWorkers: '100%',
  // Recycle a worker once it crosses this resident-memory threshold. Over the
  // full suite a worker keeps the same process alive across hundreds of test
  // files; without recycling, memory accumulates and GC grows aggressive.
  workerIdleMemoryLimit: '512MB',
  // Per-test ceiling. Jest's 5 s default is too tight for CI, where the
  // suite runs under v8 coverage on a shared runner and the heavier suites take
  // several times longer than locally. Matches the integration
  // config.
  testTimeout: 30000,
  coverageProvider: 'v8',
  collectCoverageFrom: [
    'lib/**/*.{js,ts}',
    'server/**/*.{js,ts}',
    '!**/*.d.ts',
    '!**/node_modules/**',
    '!**/coverage/**',
    '!**/jest.config.ts',
  ],
  coverageReporters: ['text', 'lcov', 'json-summary'],
  coverageDirectory: 'coverage',
}

export default jestConfig
