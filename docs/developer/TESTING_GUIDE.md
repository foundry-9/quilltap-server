# Quilltap Testing Guide

This guide documents testing conventions, patterns, and infrastructure for Quilltap unit tests.

## Table of Contents

- [Overview](#overview)
- [Test Infrastructure](#test-infrastructure)
- [What a test must do](#what-a-test-must-do)
- [Writing Tests](#writing-tests)
- [Mock Patterns](#mock-patterns)
- [Test Organization](#test-organization)
- [Grep-tests](#grep-tests)
- [Type-checking tests](#type-checking-tests)
- [Running Tests](#running-tests)
- [Coverage](#coverage)
- [Best Practices](#best-practices)

## Overview

Quilltap uses Jest for unit testing with the following goals:

- **Comprehensive coverage** of business logic, utilities, and critical paths
- **Fast execution** through effective mocking and parallelization
- **Maintainable tests** using factories, centralized mocks, and clear patterns
- **Gated before work lands:** [`/commit`](../../.claude/commands/commit.md) step 7 runs `npm run lint`, `npx tsc`, `npm run typecheck:tests`, `npm run test:unit` and `npm run test:integration`. CI (`.github/workflows/ci.yml`) runs lint and both type-checks on every push to and pull request into `main` and `bugfix`, the unit suite in four shards on four runners at once (plain on pull requests, under coverage on pushes, with one merged report) and the integration suites in a job of their own. A pull request that changes only docs skips the suites. The pre-commit hook runs no tests (see [Pre-commit Hook](#pre-commit-hook)).

### Test Types

- **Unit tests** (`__tests__/unit/`, and `__tests__/` folders beside the source under `lib/`, `components/`, `app/` and `packages/`) - Test individual functions, classes, and modules in isolation
- **Integration tests** (`__tests__/integration/`, named `*.integration.test.*`) - Test migrations, repositories, the CLI and multi-module interactions against real SQLite, under `jest.integration.config.ts`. None lives in the unit tree (`__tests__/unit/helpers/tests-exercise-source-guard.test.ts` fails if one does)
  - A suite that needs the whole data layer (every migration, all three databases, `getRepositories()`) starts a throwaway instance with `startRealInstance` (`__tests__/helpers/real-instance.ts`) and copies the mock block from `__tests__/integration/lib/repositories/single-user-equivalence.integration.test.ts` (the real `better-sqlite3` by absolute path, the manager and repository factory unmocked, the checkpoint timers and instance lock stubbed). That suite's snapshot is the proof that the `userId` refactor phases change nothing a user sees.

- **End-to-end tests** (`web/e2e/`, Playwright) - Drive a real browser against the built server on a fresh data folder, the same specs once per UI (React and Angular), with axe audits of the same pages. They are the 5.0 port's parity evidence. Their guide is [web/e2e/README.md](../../web/e2e/README.md): how to add a spec, run one project, use the provider stand-in and declare a surface that is not ported yet.

This guide focuses on **unit tests**.

## Test Infrastructure

### Configuration

Tests are configured in [jest.config.ts](../../jest.config.ts):

- **Compiler**: `@swc/jest` with the repository's [`.swcrc`](../../.swcrc) (TypeScript, the automatic JSX runtime), in both Jest configs; it hoists `jest.mock` above the imports. The `@/` alias is not rewritten by the compiler: `moduleNameMapper` resolves it. Style sheets and images map to `__mocks__/style-stub.js` and `__mocks__/file-stub.js`. Jest loads no `.env` file: `jest.setup.ts` sets the variables tests need, and a test that needs another sets it itself. `next/dynamic` is not rewritten as Next's own build rewrites it; the loader runs as written.
- **Two projects, chosen by file name**: a `*.test.ts` or `*.test.js` file runs in the `node` project (the node environment); a `*.test.tsx` or `*.test.jsx` file runs in the `dom` project (jsdom). A `.ts` test that needs a DOM without JSX (a hook under `renderHook`, a module that reads `window` or `document`) starts with a `@jest-environment jsdom` docblock. Never write `@jest-environment node`: it is the default for a `.ts` test. `--selectProjects node` or `--selectProjects dom` runs one project.
- **Workers**: `maxWorkers: '100%'`. Jest's default leaves one core idle, which on a 4-core runner is a quarter of the machine.
- **Setup file**: [jest.setup.ts](../../jest.setup.ts) - Global mocks and test utilities. It loads [jest.setup.dom.ts](../../jest.setup.dom.ts) (Testing Library, the jest-dom matchers, the 10-second `findBy`/`waitFor` ceiling) only when the test has a DOM
- **Integration suites**: [jest.integration.config.ts](../../jest.integration.config.ts) adds [jest.integration.setup.ts](../../jest.integration.setup.ts), which turns off the root `__mocks__/better-sqlite3.ts` stand-in, and maps a bare `better-sqlite3` to the real driver. CLI code run in-process under these suites gets the real driver even where the CLI's own `node_modules` is not installed (CI); it needs no per-file `jest.mock`.
- **Coverage**: v8 provider with text, lcov, and json-summary reporters
- **Transform**: Handles TypeScript, JSX, and ESM modules

### Global Mocks

[jest.setup.ts](../../jest.setup.ts) provides mocked versions of:

- **LLM**: the `openai` and `@anthropic-ai/sdk` packages, `@/lib/llm`, `@/lib/llm/plugin-factory`, `@/lib/plugins/provider-validation`, `@/lib/services/llm-logging.service`
- **Database**: `@/lib/repositories/factory`, `@/lib/database/manager` (and `better-sqlite3` through `moduleNameMapper`)
- **Storage**: `@/lib/file-storage/manager`, the three document-store bridges, `@/lib/embedding/embedding-service`, `@/lib/embedding/vector-store`, `@/lib/files/tag-inheritance`
- **Infrastructure**: `@/lib/auth/session`, `@/lib/startup/startup-state`, `@/lib/encryption`, the session provider, `fetch`

These mocks apply to every test file. A suite whose subject is one of these modules must take the real one back first (`jest.unmock('@/lib/encryption')`, or `jest.requireActual`): without that it asserts on the mock. See [What a test must do](#what-a-test-must-do).

### Test Fixtures

Two critical fixture files power most tests:

#### 1. [test-factories.ts](__tests__/unit/lib/fixtures/test-factories.ts)

Factory functions for creating test data with sensible defaults:

```typescript
import { createMockCharacter, createMockChat, createMockMemory } from '../fixtures/test-factories'

const character = createMockCharacter({
  name: 'Test Character',
  userId: 'user-123'
})

const chat = createMockChat({
  characterIds: [character.id],
  userId: 'user-123'
})
```

Available factories:
- `createMockCharacter()` - Character entities
- `createMockChat()` - Chat sessions
- `createMockMessage()` - Chat messages
- `createMockMemory()` - Memory entities
- `createMockProfile()` - User profiles
- `createMockTag()` - Tags
- `createMockFile()` - File metadata
- `createMockExport()` / `createMockImport()` - Export/import data
- `createMockSyncInstance()` - Sync configurations
- And many more...

**Best practice**: Always use factories instead of manually constructing test objects.

#### 2. [mock-repositories.ts](__tests__/unit/lib/fixtures/mock-repositories.ts)

Centralized repository mocking utilities:

```typescript
import { createMockUserRepositories, configureFindById } from '../fixtures/mock-repositories'

const mockRepos = createMockUserRepositories()
const character = createMockCharacter()

configureFindById(mockRepos.charactersRepository, character)

// Test code that calls charactersRepository.findById()
```

Available utilities:
- `createMockUserRepositories()` - The user's repositories (characters, chats, tags, profiles, memories, files, LLM logs), shaped as the retired per-user container was
- `createMockGlobalRepositories()` - Global/system repositories
- `plainRepositoryMocks(global, user)` (`__tests__/helpers/plain-repository-mocks.ts`) - One `getRepositories()` mock from the two: the user mock's `findAll()`, `findApiKeyById()` and `findDefault()` answer the same base names, and its `getAllApiKeys()` and `llmLogs.countByUserId()` answer `getApiKeys()` and `llmLogs.count()` (no base method takes a `userId` since Phase 9). A method both mocks define and the code could reach either way throws, so the suite picks one
- `configureFindById()` - Set up findById mock responses
- `configureFindAll()` - Set up findAll/list mock responses
- `configureCreate()` - Set up create mock responses
- `configureUpdate()` - Set up update mock responses
- `configureDelete()` - Set up delete mock responses

## What a test must do

A test exists to fail when the code is wrong. These rules are what makes that possible; ten test files that broke them were removed on 2026-12-14, and several had gone on passing long after the module they described was deleted.

1. **Run the code under test.** Import the module and call it. Never paste the function into the test file, write a class "matching the implementation", or describe the logic in a comment and assert on a literal built two lines above. If the logic is private, test it through the exported function that uses it, or export it.
2. **Never assert on your own mock.** `mock.mockReturnValue(x); expect(mock()).toBe(x)` tests Jest. A mock stands in for a dependency of the subject; the assertion is on what the subject did with it.
3. **Never mock the subject.** `jest.mock` of the module under test (or leaving a global mock from `jest.setup.ts` in place over it) replaces everything the test is about.
4. **A test must be able to fail.** Before you commit a new test, break the code it covers and watch it go red.
5. **No dependence on speed.** A test that passes only because a millisecond went by, or fails when the machine is busy, is wrong: control the clock (`jest.useFakeTimers`, a `now` parameter) or fix the comparison.
6. **When code is deleted, delete its tests** in the same commit, and when a test is the only thing that still imports a module, ask whether the module is dead.

`__tests__/unit/helpers/tests-exercise-source-guard.test.ts` enforces the floor of rule 1: every test file loads something from the application, reads the source tree, or drives a helper that does. It cannot see rules 2 to 5; a reviewer has to.

## Writing Tests

### File Structure

A unit test goes under `__tests__/unit/` at the path of its subject, with a `.test.ts` or `.test.tsx` suffix. Nothing sits loose in `__tests__/unit/` itself (the guard above fails if a file does). Existing tests in a `__tests__/` folder beside their source (`lib/memory/__tests__/`, for one) stay where they are, and a new test for the same module may join them.

The suffix picks the environment: `.test.tsx` renders in jsdom, `.test.ts` runs in node ([Configuration](#configuration)).

```
Source:                         Test:
lib/services/search.service.ts  __tests__/unit/lib/services/search.service.test.ts
hooks/useDialogState.ts         __tests__/unit/hooks/useDialogState.test.ts
components/chat/ChatInput.tsx   __tests__/unit/components/chat/ChatInput.test.tsx
```

### Basic Test Template

```typescript
/**
 * Unit Tests for [Module Name]
 * Tests lib/[path]/[module].ts
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals'

// Import the module under test
import { functionToTest } from '@/lib/module'

// Import test utilities
import { createMockCharacter } from '../fixtures/test-factories'

// Mock dependencies that aren't globally mocked
jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
  }
}))

describe('Module Name', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  describe('functionToTest', () => {
    it('should handle normal case', () => {
      const input = 'test input'
      const result = functionToTest(input)
      expect(result).toBe('expected output')
    })

    it('should handle edge case', () => {
      const result = functionToTest(null)
      expect(result).toBeNull()
    })

    it('should throw on invalid input', () => {
      expect(() => functionToTest(undefined)).toThrow('Invalid input')
    })
  })
})
```

### Testing Async Functions

```typescript
describe('asyncFunction', () => {
  it('should resolve with result', async () => {
    const result = await asyncFunction('param')
    expect(result).toEqual({ success: true })
  })

  it('should reject on error', async () => {
    await expect(asyncFunction('bad')).rejects.toThrow('Error message')
  })
})
```

### Testing with Repositories

```typescript
import { createMockUserRepositories, configureFindById } from '../fixtures/mock-repositories'
import { createMockChat } from '../fixtures/test-factories'
import { getChatWithCharacters } from '@/lib/services/chat.service'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn()
}))

describe('getChatWithCharacters', () => {
  let mockRepos: ReturnType<typeof createMockUserRepositories>

  beforeEach(() => {
    mockRepos = createMockUserRepositories()
    const { getRepositories } = require('@/lib/repositories/factory')
    getRepositories.mockReturnValue(mockRepos)
  })

  it('should return chat with characters', async () => {
    const chat = createMockChat()
    const character = createMockCharacter()
    
    configureFindById(mockRepos.chatsRepository, chat)
    configureFindAll(mockRepos.charactersRepository, [character])

    const result = await getChatWithCharacters('chat-123', 'user-123')

    expect(result).toEqual({
      chat,
      characters: [character]
    })
  })
})
```

`jest.setup.ts` already mocks `@/lib/repositories/factory` for every test; a test's own `jest.mock` replaces it, and `jest.unmock` gives the real factory.

**The repository locator follows the factory.** The document-store, vault and overlay modules (`lib/mount-index/database-store.ts`, `lib/characters/vault/*`, the store overlays, …) import `getRepositories` from `@/lib/repositories/locator`, not from the factory ([data-and-jobs.md](rules/data-and-jobs.md#repositories)). Both Jest configs map that module to `__mocks__/repositories-locator.ts`, which re-exports `getRepositories` and `getRepositoriesSafe` from `@/lib/repositories/factory`, so whatever a test does to the factory (an automock, a mock factory, the real one) is what those modules see. Mock the factory, never the locator. The mapper's pattern matches the `@/` form and a relative `../repositories/locator` or `./repositories/locator`; it does not match `./locator` (the factory's own import) or `../../../../lib/repositories/locator`, which is how `__tests__/unit/lib/repositories/locator.test.ts` loads the real module.

## Mock Patterns

### Module Mocking

Mock external dependencies at the top of test files:

```typescript
// Mock the logger
jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
  }
}))

// Mock a service module
jest.mock('@/lib/services/other-service', () => ({
  functionFromOtherService: jest.fn()
}))
```

### Function Mocking

```typescript
const mockFunction = jest.fn()

// Set return value
mockFunction.mockReturnValue('result')

// Set async return value
mockFunction.mockResolvedValue({ data: 'result' })

// Set error
mockFunction.mockRejectedValue(new Error('Failed'))

// Verify calls
expect(mockFunction).toHaveBeenCalledWith('arg1', 'arg2')
expect(mockFunction).toHaveBeenCalledTimes(1)
```

### Repository Mocking Pattern

Standard pattern for mocking repository methods:

```typescript
const mockRepos = createMockUserRepositories()

// Configure specific responses
mockRepos.chatsRepository.findById = jest.fn().mockResolvedValue(createMockChat())
mockRepos.charactersRepository.findAll = jest.fn().mockResolvedValue([createMockCharacter()])

// Or use helper utilities
configureFindById(mockRepos.chatsRepository, createMockChat())
configureFindAll(mockRepos.charactersRepository, [createMockCharacter()])
```

### Testing API Routes

```typescript
import { GET } from '@/server/routes/v1/characters/route'
import { createMockCharacter } from '../fixtures/test-factories'
import { createMockUserRepositories } from '../fixtures/mock-repositories'

jest.mock('@/lib/repositories/factory')
jest.mock('@/lib/auth/session')

describe('GET /api/v1/characters', () => {
  let mockRepos: ReturnType<typeof createMockUserRepositories>

  beforeEach(() => {
    mockRepos = createMockUserRepositories()
    const { getRepositories } = require('@/lib/repositories/factory')
    getRepositories.mockReturnValue(mockRepos)

    const { getSessionUserId } = require('@/lib/auth/session')
    getSessionUserId.mockResolvedValue('user-123')
  })

  it('should return characters list', async () => {
    const characters = [createMockCharacter(), createMockCharacter()]
    mockRepos.charactersRepository.findAll = jest.fn().mockResolvedValue(characters)

    const request = new Request('http://localhost:3000/api/v1/characters')
    const response = await GET(request)

    expect(response.status).toBe(200)
    const data = await response.json()
    expect(data).toEqual({ characters })
  })
})
```

### Testing React Hooks

```typescript
import { renderHook, act, waitFor } from '@testing-library/react'
import { useDialogState } from '@/hooks/useDialogState'

describe('useDialogState', () => {
  it('should initialize with closed state', () => {
    const { result } = renderHook(() => useDialogState())
    expect(result.current.isOpen).toBe(false)
  })

  it('should open and close dialog', () => {
    const { result } = renderHook(() => useDialogState())

    act(() => {
      result.current.open()
    })
    expect(result.current.isOpen).toBe(true)

    act(() => {
      result.current.close()
    })
    expect(result.current.isOpen).toBe(false)
  })
})
```

### Testing React Components

```typescript
import { render, screen, fireEvent } from '@testing-library/react'
import { CharacterCard } from '@/components/characters/CharacterCard'
import { createMockCharacter } from '../fixtures/test-factories'

describe('CharacterCard', () => {
  it('should render character name', () => {
    const character = createMockCharacter({ name: 'Test Character' })
    render(<CharacterCard character={character} />)
    
    expect(screen.getByText('Test Character')).toBeInTheDocument()
  })

  it('should call onSelect when clicked', () => {
    const character = createMockCharacter()
    const onSelect = jest.fn()
    
    render(<CharacterCard character={character} onSelect={onSelect} />)
    
    fireEvent.click(screen.getByRole('button'))
    expect(onSelect).toHaveBeenCalledWith(character.id)
  })
})
```

## Test Organization

### Describe Blocks

Organize tests hierarchically:

```typescript
describe('SearchService', () => {
  describe('parseQuery', () => {
    it('should parse simple query', () => { /* ... */ })
    it('should handle empty query', () => { /* ... */ })
    it('should parse with filters', () => { /* ... */ })
  })

  describe('matchContent', () => {
    it('should match exact phrase', () => { /* ... */ })
    it('should be case insensitive', () => { /* ... */ })
    it('should return null for no match', () => { /* ... */ })
  })
})
```

### Test Naming

Use descriptive names that explain the scenario and expected outcome:

```typescript
// Good
it('should return null when chat is not found', () => { /* ... */ })
it('should throw error when user is not authorized', () => { /* ... */ })
it('should compress messages when context exceeds threshold', () => { /* ... */ })

// Avoid
it('works', () => { /* ... */ })
it('test chat', () => { /* ... */ })
it('returns data', () => { /* ... */ })
```

### Setup and Teardown

```typescript
describe('Module', () => {
  // Runs once before all tests in this describe block
  beforeAll(() => {
    // One-time setup
  })

  // Runs before each test
  beforeEach(() => {
    jest.clearAllMocks()
  })

  // Runs after each test
  afterEach(() => {
    // Cleanup
  })

  // Runs once after all tests in this describe block
  afterAll(() => {
    // Final cleanup
  })
})
```

## Grep-tests

A grep-test reads the source tree and fails when a pattern appears where it should not: a chokepoint fence ("only this module may call that"), a guard ("nothing under here spells that path"), or a ratchet that tolerates known violations and may only shrink. They are how the "one door per decision" rules in CLAUDE.md stay true.

- **Name** the file `*-chokepoint.test.ts`, `*-fence.test.ts` or `*-guard.test.ts`.
- **List files through [`__tests__/helpers/source-tree.ts`](../../__tests__/helpers/source-tree.ts)**, never with your own `readdirSync` walk. `readSourceFiles({ roots, extensions?, includeTests?, exclude? })` returns `{ rel, abs, text }` for each file, and `listSourceFiles` returns only the repo-relative paths. The list comes from `git ls-files --cached --others --exclude-standard`, so `.gitignore` is the one ignore list (`node_modules`, `.next`, `coverage`, plugin installs and agent worktrees never appear) and a new file that is not yet staged is still scanned. A test states its roots, its allowlists and its patterns, and nothing else.
- **Defaults:** `.ts` and `.tsx` files; tests and mocks (`__tests__/`, `__mocks__/`, `*.test.*`, `*.spec.*`) are dropped unless `includeTests: true`. Use `exclude` (repo-relative path prefixes, or patterns tested against the path) to leave out generated or deliberately exempt folders, and `extensions` when the fence covers `.js`, `.mjs` or `.css` too.
- **Comments:** when a comment could match the pattern (a docblock naming the thing the fence forbids), run the text through `stripComments`. It blanks `//` and block comments outside strings, templates and regular expressions, and keeps the line breaks, so a failure can still cite a line number.
- **A ratchet** computes `{ file: count }`, keeps its baseline as a literal object in the test file, and passes both to `compareWithBaseline`, which returns `added`, `grown`, `shrunk` and `gone`. The test fails on any non-empty list, naming the files: new or grown violations are fixed; shrunk or gone ones come out of the baseline in the same commit. The baseline always equals the tree. One exception: the layer ratchet (`__tests__/unit/architecture/layering.test.ts`) keeps its baseline in `architecture/baseline.json`, keyed by file edge, because ESLint reads it too ("Layers" in [platform.md](rules/platform.md#layers)).
- **Prove the fence can fail.** A fence that scans nothing passes forever: assert the file count is above a floor, or that a known file is in the list, and add a case that shows the pattern catches what it should.
- **Cost.** A grep-test reads thousands of files, and there are about a hundred of them: before 2026-12-14 they were a fifth of the unit suite's CPU time. `stripComments` keeps one answer per text for the life of a test file, so call it freely, but read the tree once (in `beforeAll` or a module-level constant) and share it between cases. `buildImportGraph(roots, { emitted: true })` transpiles every file, about half a minute for the whole tree; it keeps each file's answer in `.cache/quilltap-tests/` (ignored by git), keyed by the file's content, and CI restores that folder.
- **One walker.** `__tests__/unit/helpers/source-tree.test.ts` fails if another test both walks a directory and reads source under `lib/`, `app/`, `components/`, `hooks/`, `migrations/`, `packages/` or `plugins/`. A test that walks a temporary directory it built, or a folder that is not source, goes on that test's allowlist with a reason. A new grep-test is not an exception.

## Type-checking tests

Jest's SWC transform strips types without checking them, and `tsconfig.json` (what `npx tsc` checks) excludes `__tests__/` and `scripts/`. A second project, [`tsconfig.tests.json`](../../tsconfig.tests.json), checks them, and `npm run typecheck:tests` ([`scripts/typecheck-tests.mjs`](../../scripts/typecheck-tests.mjs)) runs it.

- **What it checks:** `__tests__/**`, `scripts/**/*.ts`, `jest.setup.ts`, `jest.setup.dom.ts`, `jest.integration.setup.ts` and the `.d.ts` files under `types/` and `lib/`, with the same settings as the app plus three that match what Jest runs: `@quilltap/plugin-sdk` and its three other entries resolve to their source under `packages/plugin-sdk/src/` (as Jest's `moduleNameMapper` does), every file is a module (`moduleDetection: "force"`), and [`types/jest-dom-globals.d.ts`](../../types/jest-dom-globals.d.ts) declares the jest-dom matchers on `@jest/globals`'s `expect`. Only errors in files under `__tests__/` and `scripts/` count. Errors elsewhere are listed as "not counted": `lib/` and the rest of the app are `npx tsc`'s job, and plugin sources are checked by `npm run build:plugins`.
- **The baseline:** [`scripts/typecheck-tests.baseline.json`](../../scripts/typecheck-tests.baseline.json) is empty (`{}`) since 2026-12-12: every test file type-checks. It held the errors the tests had when the check arrived, as `{ "<file>": { "TSnnnn": count } }`, with no line numbers, and the check passes only when the counts equal it exactly, so today any type error in a test fails it.
- **A new error** (any count above the baseline, or a file or code not in it) fails with `baseline N, now M`, every diagnostic of that code in that file, and "Fix the new error. The baseline only shrinks." Fix it; don't raise the baseline.
- **A fixed error** also fails: the baseline is stale. Run `npm run typecheck:tests -- --update` and commit the baseline with the fix. `--update` only lowers counts and removes entries; it refuses, writing nothing, if any count would rise or a new file or code would appear.
- **Moving a test file** is the one reason to raise an entry by hand: move its entry to the new path in the same commit, so the change is visible in review.
- **Where it runs:** `/commit` step 7, CI's Lint job and the release checklist's verify step. It is not part of `npm run lint`. It takes about 23 seconds cold and 4 seconds warm (`tsconfig.tests.tsbuildinfo`, ignored by git, keeps the incremental state).
- Every test file must type-check cleanly; the baseline is empty and stays empty. Never fix a test type error with `@ts-ignore`, `@ts-expect-error` or `any`: type the mock (`jest.mocked`, `jest.fn<typeof fn>()`), build fixtures with the factories in `__tests__/unit/lib/fixtures/test-factories.ts`, and where a test passes a value the types forbid on purpose (a legacy or malformed shape), type it once as a named constant with a comment. How the baseline was burned down is in [the 4.17 gates spec](features/complete/refactor-4-17-gates-and-tooling.md) §9.

## Running Tests

### NPM Scripts

```bash
# Run the unit suite, then the integration suites
npm test

# Run the unit suite only (pass a path or pattern after --)
npm run test:unit

# Run tests in watch mode
npm run test:watch

# Run tests with coverage
npm run test:coverage

# Run specific test file
npm run test:unit -- search.service.test.ts

# Run one project: node (.ts and .js tests) or dom (.tsx tests)
npm run test:unit -- --selectProjects node

# Run one shard of four, as each CI runner does
npm run test:unit -- --shard=1/4

# Run tests matching pattern
npm run test:unit -- --testNamePattern="should parse query"

# Run integration tests
npm run test:integration

# Type-check __tests__/ and scripts/ against the baseline
npm run typecheck:tests
```

### Pre-commit Hook

The `.githooks/pre-commit` hook runs no lint, tests or type-check. It has four steps:
1. Stops the Node processes running from this checkout (the dev server among them)
2. Removes the `.next` directory
3. Stops watchman watching this repository
4. Refreshes `package-lock.json` (`npm install --package-lock-only`), regenerates the plugin manifest schema, rebuilds the plugins, and stages the lockfile, `package.json`, `README.md`, `packages/quilltap/package.json`, the schema and `plugins/`

A docs-only commit (`/commit docs-only`, or any `/commit` whose staged files `scripts/docs-only.sh --staged` passes) skips the hook with `--no-verify` and runs only the spelling sweep, so the hook can't stage another session's `plugins/` or `package.json` changes into it.

The checks run in [`/commit`](../../.claude/commands/commit.md) step 7 and in CI. Which gate runs where is in the Gates table in [workflow.md](rules/workflow.md#gates).

### Debugging Tests

```bash
# Run with verbose output
npm test -- --verbose

# Run single test file with debugging
node --inspect-brk node_modules/.bin/jest search.service.test.ts

# Use VSCode debugger
# Add breakpoint, press F5, select "Jest Current File"
```

## Coverage

### Viewing Coverage

```bash
# Generate coverage report
npm run test:coverage

# View HTML report
open coverage/lcov-report/index.html
```

`npm run test:coverage` runs `scripts/test-coverage-sharded.mjs`: the suite in sequential Jest shards (3 by default; set `COVERAGE_SHARDS` for another count), each its own Jest process, then one merged report in `coverage/`. A single unsharded coverage run holds every module's v8 coverage in the Jest parent until it ends, and at ~2,400 test files that outgrew a 12 GB heap. Arguments after `--` go to every shard (a path filter, for one). Every shard runs even after one fails; the command fails if any shard did, and writes the merged report only when all pass.

CI does not run the shards in sequence: each of its four unit-test runners runs one with `node scripts/test-coverage-sharded.mjs --only-shard=<n>/4`, which leaves `coverage/shards/<n>/coverage-final.json`, and the Coverage job collects the four and runs `node scripts/test-coverage-sharded.mjs --merge-only`.

### Coverage Reports

Coverage data is generated in multiple formats:

- **Text**: Displayed in terminal
- **LCOV**: `coverage/lcov.info` (for CI tools)
- **JSON**: `coverage/coverage-summary.json`
- **HTML**: `coverage/lcov-report/index.html` (detailed browser view)

### Current Coverage Goals

Quilltap does not currently enforce coverage thresholds, allowing flexibility during rapid development. However, these informal targets guide our testing:

- **Critical paths** (services, API layer): Aim for 80-85%
- **Business logic** (utilities, repositories): Aim for 70-80%
- **Components**: Aim for 60-70%
- **Global**: Aim for 70%+

## Best Practices

### 1. Test Behavior, Not Implementation

```typescript
// Good - tests the behavior
it('should return formatted time string', () => {
  const result = formatTime(1000)
  expect(result).toBe('1s')
})

// Avoid - tests implementation details
it('should call Date constructor', () => {
  formatTime(1000)
  expect(Date).toHaveBeenCalled() // Too coupled to implementation
})
```

### 2. Use Factories for Test Data

```typescript
// Good - uses factory
const character = createMockCharacter({ name: 'Test' })

// Avoid - manual construction
const character = {
  id: 'char-123',
  userId: 'user-123',
  name: 'Test',
  description: '',
  createdAt: new Date(),
  updatedAt: new Date(),
  // ... 20 more required fields
}
```

### 3. Keep Tests Independent

```typescript
// Good - each test is isolated
describe('CharacterService', () => {
  beforeEach(() => {
    mockRepos = createMockUserRepositories()
  })

  it('test 1', () => { /* uses fresh mockRepos */ })
  it('test 2', () => { /* uses fresh mockRepos */ })
})

// Avoid - tests depend on each other
let sharedCharacter: Character
it('should create character', () => {
  sharedCharacter = await createCharacter()
})
it('should update character', () => {
  await updateCharacter(sharedCharacter.id) // Depends on previous test
})
```

### 4. Test Edge Cases

```typescript
describe('parseQuery', () => {
  it('should parse normal query', () => { /* ... */ })
  
  // Edge cases
  it('should handle empty string', () => { /* ... */ })
  it('should handle null', () => { /* ... */ })
  it('should handle undefined', () => { /* ... */ })
  it('should handle very long input', () => { /* ... */ })
  it('should handle special characters', () => { /* ... */ })
})
```

### 5. Clear Assertions

```typescript
// Good - specific assertions
expect(result).toEqual({ id: 'chat-123', name: 'Test Chat' })
expect(mockFunction).toHaveBeenCalledWith('expected-arg')

// Avoid - vague assertions
expect(result).toBeTruthy()
expect(mockFunction).toHaveBeenCalled()
```

### 6. Mock External Dependencies Only

```typescript
// Good - only mocks the subject's dependencies
jest.mock('@/lib/repositories/factory') // A dependency
jest.mock('openai') // External

// Avoid - mocking the module under test
jest.mock('@/lib/services/search.service') // This is what we're testing!
```

### 7. Use Descriptive Test Data

```typescript
// Good - clear what's being tested
const query = 'search term'
const emptyQuery = ''
const longQuery = 'a'.repeat(1000)

// Avoid - unclear test data
const q = 'test'
const q2 = ''
const q3 = 'aaaaaaa...'
```

## Common Patterns by Module Type

### Testing Services

Focus on business logic, error handling, and repository interactions:

```typescript
import { createMockUserRepositories, configureFindById } from '../fixtures/mock-repositories'

describe('ChatService', () => {
  let mockRepos: ReturnType<typeof createMockUserRepositories>

  beforeEach(() => {
    mockRepos = createMockUserRepositories()
  })

  it('should filter chats by excluded tags', () => { /* ... */ })
  it('should throw error when chat not found', () => { /* ... */ })
  it('should log warning when cache miss', () => { /* ... */ })
})
```

### Testing Utilities

Focus on input/output transformations and edge cases:

```typescript
describe('formatTime', () => {
  it('should format seconds', () => {
    expect(formatTime(30)).toBe('30s')
  })

  it('should format minutes and seconds', () => {
    expect(formatTime(90)).toBe('1m 30s')
  })

  it('should handle zero', () => {
    expect(formatTime(0)).toBe('0s')
  })

  it('should handle negative values', () => {
    expect(formatTime(-10)).toBe('0s')
  })
})
```

### Testing API Routes

Focus on authentication, authorization, request/response formats:

```typescript
import { POST } from '@/server/routes/v1/characters/route'

jest.mock('@/lib/auth/session')
jest.mock('@/lib/repositories/factory')

describe('POST /api/v1/characters', () => {
  it('should create character', async () => { /* ... */ })
  it('should return 401 when not authenticated', async () => { /* ... */ })
  it('should validate required fields', async () => { /* ... */ })
  it('should use action dispatch for sub-actions', async () => { /* ... */ })
})
```

### Testing Hooks

Focus on state management, side effects, cleanup:

```typescript
import { renderHook, act } from '@testing-library/react'

describe('useAsyncOperation', () => {
  it('should track loading state', async () => {
    const { result } = renderHook(() => useAsyncOperation())
    
    expect(result.current.loading).toBe(false)
    
    act(() => {
      result.current.execute(async () => {})
    })
    
    expect(result.current.loading).toBe(true)
  })
})
```

### Testing Components

Focus on rendering, user interactions, accessibility:

```typescript
import { render, screen, fireEvent } from '@testing-library/react'

describe('ChatInput', () => {
  it('should render textarea', () => {
    render(<ChatInput onSend={jest.fn()} />)
    expect(screen.getByRole('textbox')).toBeInTheDocument()
  })

  it('should call onSend with message', () => {
    const onSend = jest.fn()
    render(<ChatInput onSend={onSend} />)
    
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Hello' } })
    fireEvent.click(screen.getByText('Send'))
    
    expect(onSend).toHaveBeenCalledWith('Hello')
  })
})
```

## Troubleshooting

### Common Issues

#### ESM Module Errors

If you see "Cannot use import statement outside a module":

1. Check `jest.config.ts` has correct `transformIgnorePatterns`
2. Add the package to the transform ignore patterns if needed

#### `document is not defined` / `window is not defined`

The test is a `.ts` file, so it runs in node. If it renders or needs the DOM, rename it `.test.tsx` when it has JSX, or start it with a `@jest-environment jsdom` docblock when it does not (a hook under `renderHook`, for one).

#### Type Errors in Tests

TypeScript strict mode applies to tests. Common fixes:

```typescript
// Add type assertions
const result = someFunction() as SomeType

// Use non-null assertion when you know it's safe
const value = maybeUndefined!

// Provide explicit types
const mock = jest.fn<ReturnType, Parameters>()
```

#### Async Test Timeouts

If tests timeout on async operations:

```typescript
// Increase timeout for specific test
it('should complete long operation', async () => {
  // Test code
}, 10000) // 10 second timeout

// Or set timeout for all tests in describe
describe('SlowModule', () => {
  jest.setTimeout(10000)
  
  it('test 1', async () => { /* ... */ })
})
```

#### Component Tests That Pass Locally and Time Out on CI

The GitHub Actions runner is roughly two to three times slower than a
developer Mac on jsdom component tests (the theme-editor folder: about 9 s
locally, 20 s or more on CI). A test with no margin passes on your machine
and fails in CI. Two rules come out of this:

1. **Scope accessible-name queries to the part of the tree the test is about.**
   In jsdom, `getByLabelText` and `getByRole(..., { name })` resolve each
   candidate's label by walking the whole document, so a document-wide query
   over a form with hundreds of labelled controls is roughly cubic. Query
   inside the row, panel or toolbar instead, with `within(...)` or a helper
   such as `__tests__/helpers/theme-editor-queries.ts`. Doing this took the
   theme-editor tests from 85 s to 8 s.

2. **Give a wait an explicit timeout when what it waits for comes after more
   than one async step.** `findBy*` and `waitFor` give up after 1 second by
   default. That is enough for one fetch and a render. It is not enough on CI
   for a chain such as debounced save, then PUT, then operation, then refetch,
   then re-render. Pass `{ timeout: 4000 }` to those waits, and use the same
   value as the other tests in the file:

   ```typescript
   // The click flushes a pending save, runs the operation and re-renders
   await screen.findByRole('button', { name: 'Begin a stylesheet' }, { timeout: 4000 })
   ```

   Before you push a new component test, look at every `findBy*` and
   `waitFor` in it and ask how many async steps each one waits on.

## Resources

### Internal References

- [jest.config.ts](../../jest.config.ts) - Jest configuration
- [jest.setup.ts](../../jest.setup.ts) - Global mocks and setup
- [test-factories.ts](__tests__/unit/lib/fixtures/test-factories.ts) - Test data factories
- [mock-repositories.ts](__tests__/unit/lib/fixtures/mock-repositories.ts) - Repository mocks
- [__tests__/unit/](__tests__/unit/) - Example unit tests

### External Resources

- [Jest Documentation](https://jestjs.io/docs/getting-started)
- [Testing Library](https://testing-library.com/docs/react-testing-library/intro/)
- [Jest Matchers](https://jestjs.io/docs/expect)
- [Testing Best Practices](https://testingjavascript.com/)

---

**Last Updated**: 2026-12-14  
**Maintainer**: Foundry-9 LLC
