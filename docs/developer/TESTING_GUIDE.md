# Quilltap Testing Guide

This guide documents testing conventions, patterns, and infrastructure for Quilltap's unit tests: Jest for the server, `lib/` and the packages, and Vitest for the Angular app in `web/`.

## Table of Contents

- [Overview](#overview)
- [Test Infrastructure](#test-infrastructure)
- [What a test must do](#what-a-test-must-do)
- [Writing Tests](#writing-tests)
- [Mock Patterns](#mock-patterns)
- [Testing the Angular App](#testing-the-angular-app)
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
- **Gated before work lands:** [`/commit`](../../.claude/commands/commit.md) step 7 runs `npm run lint`, `npx tsc`, `npm run typecheck:tests`, `npm run test:unit` and `npm run test:integration`, and `npm run build:web` and `npm run test:web` when the change reaches the Angular app. CI (`.github/workflows/ci.yml`) runs lint and both type-checks on every push to and pull request into `main` and `bugfix`, the unit suite in four shards on four runners at once (plain on pull requests, under coverage on pushes, with one merged report) the integration suites in a job of their own, the Angular app's build and specs in another, and the end-to-end specs on five runners. A pull request that changes only docs skips the suites. The pre-commit hook runs no tests (see [Pre-commit Hook](#pre-commit-hook)).

### Test Types

- **Unit tests** (`__tests__/unit/`, and `__tests__/` folders beside the source under `lib/` and `packages/`) - Test individual functions, classes, and modules in isolation
- **Integration tests** (`__tests__/integration/`, named `*.integration.test.*`) - Test migrations, repositories, the CLI and multi-module interactions against real SQLite, under `jest.integration.config.ts`. None lives in the unit tree (`__tests__/unit/helpers/tests-exercise-source-guard.test.ts` fails if one does)
  - A suite that needs the whole data layer (every migration, all three databases, `getRepositories()`) starts a throwaway instance with `startRealInstance` (`__tests__/helpers/real-instance.ts`), and its first import is `__tests__/helpers/real-instance-mocks`; see [A real instance](#a-real-instance)

- **Angular specs** (`web/src/**/*.spec.ts`, Vitest through `ng test`) - Test the app's components, services and `inject…` functions in jsdom. See [Testing the Angular App](#testing-the-angular-app)
- **End-to-end tests** (`web/e2e/`, Playwright) - Drive a real browser against the built server on a fresh data folder, with axe audits of the same pages. Their guide is [web/e2e/README.md](../../web/e2e/README.md): how to add a spec, run one project and use the provider stand-in.

The rest of this guide is about the **Jest unit tests**, except where it says otherwise.

## Test Infrastructure

### Configuration

Tests are configured in [jest.config.ts](../../jest.config.ts):

- **Compiler**: `@swc/jest` with the repository's [`.swcrc`](../../.swcrc) (TypeScript), in both Jest configs; it hoists `jest.mock` above the imports. The `@/` alias is not rewritten by the compiler: `moduleNameMapper` resolves it. Jest loads no `.env` file: `jest.setup.ts` sets the variables tests need, and a test that needs another sets it itself.
- **Environment**: node, for every `*.test.ts` and `*.test.js` file. A test that needs a DOM (a module that reads `window` or `document`) starts with a `@jest-environment jsdom` docblock. Never write `@jest-environment node`: it is the default. `web/` is ignored: its specs run under Vitest.
- **Workers**: `maxWorkers: '100%'`. Jest's default leaves one core idle, which on a 4-core runner is a quarter of the machine.
- **Setup file**: [jest.setup.ts](../../jest.setup.ts) - Global mocks and test utilities, for every test. It also clears, before every test, unit and integration, what the scanner remembers of closed files whose index entries went (the `mount-index.closed-entries-gone` cache): tests write the same texts and delete their folders, so a later test's file can be handed an earlier one's inode number and would be indexed as closed (#1167). A suite needs no clean-up of its own for it; a test that plays "the hour is over" still clears it itself.
- **Integration suites**: [jest.integration.config.ts](../../jest.integration.config.ts) adds [jest.integration.setup.ts](../../jest.integration.setup.ts), which turns off the root `__mocks__/better-sqlite3.ts` stand-in, and maps a bare `better-sqlite3` to the real driver. CLI code run in-process under these suites gets the real driver even where the CLI's own `node_modules` is not installed (CI); it needs no per-file `jest.mock`.
- **Coverage**: v8 provider with text, lcov, and json-summary reporters
- **Transform**: Handles TypeScript and ESM modules

### Global Mocks

[jest.setup.ts](../../jest.setup.ts) provides mocked versions of:

- **LLM**: the `openai` and `@anthropic-ai/sdk` packages, `@/lib/llm`, `@/lib/llm/plugin-factory`, `@/lib/plugins/provider-validation`, `@/lib/services/llm-logging.service`
- **Database**: `@/lib/repositories/factory`, `@/lib/database/manager` (and `better-sqlite3` through `moduleNameMapper`)
- **Storage**: `@/lib/file-storage/manager`, the three document-store bridges, `@/lib/embedding/embedding-service`, `@/lib/embedding/vector-store`, `@/lib/files/tag-inheritance`
- **Infrastructure**: `@/lib/auth/session`, `@/lib/startup/startup-state`, `@/lib/encryption`, `fetch`

These mocks apply to every test file. A suite whose subject is one of these modules must take the real one back first (`jest.unmock('@/lib/encryption')`, or `jest.requireActual`): without that it asserts on the mock. See [What a test must do](#what-a-test-must-do).

`jest.setup.ts` replaces `global.fetch` with a mock. A test that talks to a real server on 127.0.0.1 imports `__tests__/helpers/native-fetch` first, before any module that reads the fetch globals when it loads (example: `__tests__/unit/plugins/mcp-plugin-reconnect.test.ts`).

### Test Fixtures

Two fixture files hold test data and the older repository mocks. New suites take their repositories from [`fakeRepositories`](#testing-with-repositories):

#### 1. [test-factories.ts](../../__tests__/unit/lib/fixtures/test-factories.ts)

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
- `createMockConnectionProfile()`, `createMockImageProfile()`, `createMockEmbeddingProfile()` - Provider profiles
- `createMockTag()` - Tags
- `createMockQuilltapExport()` and its parts - Export data
- `createMockSyncInstance()` - Sync configurations
- And many more...

**Best practice**: Always use factories instead of manually constructing test objects.

#### 2. [mock-repositories.ts](../../__tests__/unit/lib/fixtures/mock-repositories.ts)

**Retired: use [`fakeRepositories`](#testing-with-repositories) in a new suite, and in an old one you rework.** These mocks are not tied to the real repositories: nothing stops one from drifting from its class but the ratchet below, and a read they make fail does not fail as the real one does. The suites that use them are being moved off (`docs/developer/features/refactor-5-1-gates-and-tests.md`, S17.P13 to S17.P20).

```typescript
import { createMockUserRepositories, configureFindById } from '../fixtures/mock-repositories'

const mockRepos = createMockUserRepositories()
const character = createMockCharacter()

configureFindById(mockRepos.charactersRepository, character)

// Test code that calls charactersRepository.findById()
```

Available utilities:
- `createMockUserRepositories()` - The user's repositories (characters, chats, tags, profiles, memories, projects), shaped as the retired per-user container was
- `createMockGlobalRepositories()` - Global/system repositories
- `plainRepositoryMocks(global, user)` (`__tests__/helpers/plain-repository-mocks.ts`, retired too) - One `getRepositories()` mock from the two: both name their methods as the real repositories do, and no method takes a `userId`. A method both mocks define and the code could reach either way throws, so the suite picks one
- `configureFindById()` - Set up findById mock responses
- `configureFindAll()` - Set up findAll/list mock responses
- `configureCreate()` - Set up create mock responses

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

A unit test goes under `__tests__/unit/` at the path of its subject, with a `.test.ts` suffix. Nothing sits loose in `__tests__/unit/` itself (the guard above fails if a file does). Existing tests in a `__tests__/` folder beside their source (`lib/memory/__tests__/`, for one) stay where they are, and a new test for the same module may join them.

```
Source:                         Test:
lib/services/search.service.ts  __tests__/unit/lib/services/search.service.test.ts
server/http/router.ts           __tests__/unit/server/http/router.test.ts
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

### A real instance

`startRealInstance` makes a throwaway instance in a temporary folder: three encrypted databases at the current schema, with the rows a new instance has, behind the real `getRepositories()`.

```typescript
import '../../../helpers/real-instance-mocks'   // the first import, before anything from the source

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance'
import { getRepositories } from '@/lib/repositories/factory'

let instance: RealInstance
beforeAll(async () => { instance = await startRealInstance('qt-harbor', { template: true }) })
afterAll(async () => { await instance?.stop() })
```

- **`{ template: true }` is the way to start one.** The first call in a Jest worker builds an instance and sets it aside; every call connects to a copy of its files. Without the option the migration runner builds a new one each time: leave it out in a suite about the migrations, or one that uses `replayChain`, `beforeMigrations` or `afterMigrations`, which a template does not take. An instance from the template does not wait for the disk (`synchronous` is off). `jest.global-setup.js` makes the folder of the templates for each run and `jest.global-teardown.js` removes it.
- **`real-instance-mocks` has the mocks an instance needs:** the real driver, manager and factory, and stand-ins for the logger, the checkpoint timers and the instance lock. It throws when a source module was loaded before it. Mocks of other modules go beside it as usual. Do not mock one of its own modules: Jest runs the suite's mock first, and the shared one replaces it. A suite that needs another stand-in for one of them copies the block and is listed, with its reason, in `gate-hygiene.test.ts`, which fails on any other.
- **Work that a write starts and does not wait for can outlive the suite,** and Jest then prints "You are trying to `require` a file after the Jest environment has been torn down". The usual one is the embedding pass after a write to a document store. A suite that says nothing about embeddings mocks `enqueueEmbeddingJobsForMountPoint` of `@/lib/mount-index/embedding-scheduler` above the `real-instance-mocks` import, as `folder-store-paths.integration.test.ts` does.
- **`instance.breakTable(name)`** damages a table, so that every read and write of it is a real `SQLITE_CORRUPT` on every connection, a `DELETE` of all its rows too, while the other tables work. It returns a function that mends it. A dropped table is no substitute: a repository that ensures its table makes it again and finds it empty.
- **`whileLocked('main' | 'mountIndex', work)`** ([locked-database.ts](../../__tests__/helpers/locked-database.ts)) runs `work` while another connection holds the database's write lock: every read works and every write is a real `SQLITE_BUSY`. Use it for a save that fails after the reads before it have worked. The first request of an instance writes the user's row, so make one (`getServerSession()`) before a route is tested under it.
- **`instance.closeDatabase('main' | 'mountIndex' | 'llmLogs')`** shuts one database's handle and leaves it in place, so that every statement on it fails until the instance stops.
- **`instance.stop()`** stops the job processor with its child, and waits for the hooks that applied job writes left running (`settlePostCommitWork`), before it closes the databases, when the suite used them. It also drops the deferred work that waits for a timer (the embedding pass two seconds after a write into a store) and waits for what is running (`lib/process/deferred-work.ts`). Queueing a job starts a real job child, which works on the suite's rows. A suite that is not about the child mocks `ensureProcessorRunning` of `@/lib/background-jobs/processor`.
- One instance is connected at a time. Stop it before starting the next.

### A job and what others do meanwhile

A job's writes are made when it ends, so what matters is what somebody else did in between. [`job-replay.ts`](../../__tests__/helpers/job-replay.ts) runs a handler in the job child on a real instance, and applies its writes with the real applier:

```typescript
import '../../../helpers/real-instance-mocks'
import { applyJob, asPerson, runJob } from '../../../helpers/job-replay'   // before anything from the source
import { startRealInstance } from '../../../helpers/real-instance'

const { result, writes } = await runJob(() => handler(job), { jobType: 'AUTONOMOUS_ROOM_TURN' })
await discardLetter(vaultId, path)                                       // a person, before the job ends
await applyJob(writes, { jobType: 'AUTONOMOUS_ROOM_TURN', chatId })
```

- **`asPerson(act)`** runs `act` in the server, outside the job, from inside the handler or a mock it calls.
- **The process follows the work.** `isJobChild()` and `getRepositories()` answer for the code that asks, so a job and a person can run at the same time. The suite sets no environment variable and resets no repositories.
- **Calls to the host and the writes that travel at once** are made by the real dispatcher at once. Nothing asks whether the job holds its claim, since there is no row in the queue.
- **`chatId`** is the chat that is told of what was not saved.
- It replaces the job child's stand-ins (the runtime role, the repositories, the host-RPC client) that a suite used to write itself. Do not mock those beside it.

### Testing with Repositories

First choose what the code is tested on:

| The code | Test it with |
|---|---|
| reads, decides, writes; or deletes; or replaces; or opens a unit of work | a [real instance](#a-real-instance): a mock cannot show a lost update, a unique index or a rollback |
| runs in the job child and writes | `inJobChild` for one call; [`job-replay.ts`](#a-job-and-what-others-do-meanwhile) for a whole handler, or for what somebody else does before its writes are made |
| calls a model or a provider and reads one or two rows | `fakeRepositories` |
| pure | neither |

[`fakeRepositories`](../../__tests__/helpers/fake-repositories.ts) is the one stand-in for the container. `useFakeRepositories` also makes the mocked factory answer it.

```typescript
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'
import { createMockChat } from '../fixtures/test-factories'
import { describeChat } from '@/lib/services/describe-chat'

describe('describeChat', () => {
  let repos: FakeRepositories

  beforeEach(() => {
    repos = useFakeRepositories({ chats: { findById: async () => createMockChat({ title: 'Low tide' }) } })
  })

  it('names the chat', async () => {
    await expect(describeChat('chat-123')).resolves.toContain('Low tide')
    expect(repos.mocks.chats.findById).toHaveBeenCalledWith('chat-123')
  })

  it('does not call a chat it could not read a deleted one', async () => {
    repos.failReads('chats', 'findById')
    // ...
  })
})
```

It is typed from the real container, so a stub of a method that does not exist does not compile. A method with no stub throws `NotStubbedError` and names itself; it never answers empty, because "nothing there" is an answer the test has to give.

**A failed read is made with `failReads`, never with `mockRejectedValue`.** Many reads answer empty or null when the database fails, and a mock that throws in their place tests a path that cannot happen. `failReads('chats', 'findById')` runs the real method over a connection on which every statement fails, so the subject sees what the real code makes of it, today and after that code changes; with no method it fails every read of the repository. It refuses a method that is not a read. `failWrite('chats', 'update', code?)` rejects with the driver's error, a disk I/O error unless a code is given. An error made by hand comes from `sqliteError(code, message?)` in [`sqlite-fault.ts`](../../__tests__/helpers/sqlite-fault.ts), which has the driver's class name, code and message; a bare `new Error('database is locked')` has only the message, not the class name or the code, so `safeQuery` takes it for a refusal by the domain and throws it through a fallback. A repository method that is mocked to reject rejects with what the real one throws, from the same file: `readError(table)` for a failed read, `invalidRowError(table, id)` for a damaged row, `databaseUnavailableError()` for a connection that is not open.

**`inJobChild(work)`** runs `work` with the same container behind the real job-child proxy and answers `{ result, writes }`: an update answers `undefined` and is in `writes`. It does not change the process's role, so a suite whose subject asks `isJobChild()` sets `QUILLTAP_JOB_CHILD` itself.

**Make the fake in `beforeEach`.** `jest.resetAllMocks()` strips its mocks too, and a stripped method answers `undefined` instead of throwing.

The helper's own suite (`__tests__/unit/helpers/fake-repositories.test.ts`) calls every read of every repository on a real instance with damaged tables and through `failReads`, and fails when they differ. If it names reads that never asked the failing connection, a repository now gets its connection somewhere else: change `handOverConnection` in the helper.

**The ratchet on mocks made by hand.** `__tests__/unit/architecture/repository-mocks.test.ts` reads every test outside `web/`, and what the tests share. It counts, file by file, what `fakeRepositories` makes needless:

| Count | What it is | Instead |
|---|---|---|
| `byHand` | a mock factory for the repository factory, the locator or `@/lib/database/repositories` | leave the module to `jest.setup.ts` and call `useFakeRepositories` |
| `cast` | a container given to `getRepositories` where the types do not check it: the container is cast (`as any`, `as never`, `as unknown as …`, or plainly `as RepositoryContainer`, which hides what is left out) there or where the file makes it, its name has the type `any`, a `@ts-expect-error` or `@ts-ignore` silences it, or the mock is cast (`getRepositories as jest.Mock`, an untyped `jest.requireMock`) | `useFakeRepositories` |
| `rejectedRead` | a read made to fail by hand: `mockRejectedValue`, a rejected promise as the answer, or a function that always throws or rejects, however the test reaches the mock: under a name, through a stub that passes its call on (`(id) => mockFind(id)`), out of a table, a loop or a builder's options | `failReads` |

The counts are in `architecture/repository-mocks.json` and equal the tree. They only shrink. A new file, or a higher count, is a failure to fix, never a line to write. When you move a suite onto the fake, lower or remove its line in the same commit; the failure message says to what.

**A stub of a method, or of a repository, that the container does not have** fails outright. Code under test cannot call it, so what it answers has no effect, and `expect(stub).not.toHaveBeenCalled()` on it always passes. Assert on the door the code would use now. The gate knows a container by any of these:

- it is what `getRepositories` answers, or what `fakeRepositories` is given past its types;
- it goes by the name of one (`repos`, `ctx.repos`, `makeRepos()`, a parameter called `repos`) or by its type;
- it holds two live repositories.

In a container, a repository that does not exist is refused even when its value is made in another file. Under any other name, an object with a `findById` or the like is refused, and so is one with the name of a retired repository. **When you retire a repository, add its name to `RETIRED_REPOSITORIES`** in `__tests__/helpers/repository-mocks.ts`.

**A failure that cannot be traced** fails too. The search follows a failing mock back to the repository method it stands for. When it cannot, and the target looks like a read, the gate names the line: the name of a live read (`mockFindById`, a `findById` in any object), a mock used anywhere inside a stub of a read, a loop or a helper's parameter whose values are elsewhere, a method picked by a value the file does not give, or `getRepositories` itself made to throw. Use `failReads`. If the test has to be written so, teach `methodsOf` in `__tests__/helpers/repository-mocks.ts` the form, with a planted case. If it is no read of the container, add it to `UNTRACED_ALLOWED` in the gate with the reason. A method picked by a value from a live repository (`repos.chats[method]`) counts as a read unless the file names every value and none is one.

A stub put on later is seen too: `repos.chats.findById = …`, the same on a name for the repository, and `Object.assign(repos.chats, { … })`.

The gate reads syntax, one file at a time, so some forms pass it. A reviewer has to look for these. The list is of the ones we know, not of all there are:

- a cast, or a mock that fails, inside a builder imported from another file, or a failing function imported from one (`mockImplementation(boom)`);
- a failing mock of another file under a name that says nothing (`lookup.mockRejectedValue(…)`), or of a read whose name is one word (`count`, `list`), where the file does not show what it is;
- a stub that fails only on a condition (`if (id === 'x') throw …`), which is allowed on purpose;
- a stub of a missing method on a repository or under a name picked by a value (`repos[id].findByOwner = …`, `repos.chats[name] = …`), or anything set with `Object.defineProperty`;
- a `Proxy` that answers every name;
- a stub that only writes, of a repository that never existed, in an object with no name or type of a container.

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

Standard pattern for mocking repository methods (see [Testing with Repositories](#testing-with-repositories)):

```typescript
const repos = useFakeRepositories({
  chats: { findById: async () => createMockChat() },
})

// Or later, through the typed mocks
repos.mocks.characters.findAll.mockResolvedValue([createMockCharacter()])

// A read, and a write, that fail as the real ones do
repos.failReads('characters', 'findById')
repos.failWrite('chats', 'update')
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

## Testing the Angular App

The app's specs sit beside the file they test (`web/src/app/ui/modal.ts`, `modal.spec.ts`) and run with `npm run test:web`: Vitest with jsdom, through the Angular CLI's `test` target in `angular.json`. Jest ignores `web/`. To run one file, `npx ng test --watch=false --include='web/src/app/ui/modal.spec.ts'`.

- **What goes where.** Logic with no component in it lives in `lib/` (much of it in `lib/ui/`) and is tested with Jest under `__tests__/unit/lib/`. A spec tests what only the app does: what a component draws, what a press does, what is asked of the server.
- **Mount in the document** with `mount(HostComponent, providers)` from `web/src/app/testing/dom.ts`, so focus and `document` listeners work. Declare a small host component whose template uses the piece as a caller would. `settle(fixture)` lets effects, queries and the render they schedule finish; `pressKey`, `pressMouse`, `byText`, `nextFrame` and `clearBody` are beside it.
- **Server state:** `web/src/app/testing/query-harness.ts` gives a fresh query cache per spec (`configureQueryTestBed`), a `fetch` that answers by route (`routedFetch`) and `inContext` for an `inject…` function. `fake-web-socket.ts` stands in for the realtime socket, `workspace.ts` for the workspace. Stub `fetch` and `WebSocket` with `vi.stubGlobal`, never a module mock.
- **Each spec file is isolated** (`isolate` on the target): its own globals and modules, so its first test is the slow one. A test may take 20 seconds, and `vi.waitFor` waits 10 by default (`web/vitest.config.ts`, `web/src/test-setup.ts`); a wait ends as soon as its check passes.
- **The type-check of the app and its templates is `npm run build:web`;** `npx tsc` leaves `web/` alone.
- **jsdom has no layout and no cascade.** What depends on either (a width, a computed colour, typing in the editor as a browser does it) goes in an end-to-end spec.

The rules for components themselves are in [frontend.md](rules/frontend.md).

```typescript
import { ChangeDetectionStrategy, Component, signal } from '@angular/core'

import { byText, clearBody, mount, settle } from '../testing/dom'
import { DestructiveActions } from './destructive-actions'

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DestructiveActions],
  template: `<qt-destructive-actions confirmLabel="Delete chat" (confirmed)="count.set(count() + 1)" />`,
})
class Host {
  readonly count = signal(0)
}

describe('qt-destructive-actions', () => {
  afterEach(clearBody)

  it('says what the press does, and reports it', async () => {
    const { fixture, element } = mount(Host)
    await settle(fixture)
    byText('Delete chat', element).click()
    expect(fixture.componentInstance.count()).toBe(1)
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

**Write it with `defineFence`** ([`__tests__/helpers/fence.ts`](../../__tests__/helpers/fence.ts)). A fence is a table entry, and the helper registers its Jest cases:

```ts
import { defineFence } from '../../../helpers/fence'

defineFence({
  name: 'name matchers',
  door: "the name roster (lib/chat/name-roster.ts) to find people's names in text",
  roots: ['lib', 'server', 'web/src'],
  sees: ['lib/chat/name-roster.ts', 'server/main.ts'],
  find: /buildNameMatcher\(/,
  allowed: {
    'lib/chat/name-roster.ts': 'the door itself',
    'lib/atlas/match.ts#buildAtlasMatcher': "the roster's twin for things that are not people",
  },
  catches: ['const matcher = buildNameMatcher(character.name, options)'],
  passes: ['const roster = buildNameRoster(people)'],
})
```

- **Name** the file `*-chokepoint.test.ts`, `*-fence.test.ts` or `*-guard.test.ts`. A fence may also stand in the suite of the door it holds.
- **`door`** is what to write instead. It is in the failure message, with each place and line.
- **`roots`, `extensions`, `exclude`:** the default is `.ts` files (and `.tsx`, of which there are none). Set `extensions` when the fence covers `.js` or `.mjs` too. `exclude` takes repo-relative path prefixes, or patterns tested against the path. Tests and mocks (`__tests__/`, `__mocks__/`, `*.test.*`, `*.spec.*`) are always left out.
- **`sees`** names files that must be in the scan, so that a wrong root cannot pass. Each root must hold a file, too.
- **`find`** is a pattern, a list of them, or a function that takes the file and answers hits. The patterns run over the code without its comments, and over the whole file at once, so `[^)]*` crosses lines. A function gets `code` (no comments), `text` (with them) and `ast()` (the TypeScript syntax tree). It makes its hits with `hitAt`, and names the function around one with `enclosingFunction` if an allowance needs it.
- **`allowed`** gives a reason, of at least three words, to each `file` or `file#function` that may match. Prefer the function: a file often holds both the door and something that should go through it. The door's own file is an allowance like any other. An allowance that matches nothing fails, so it cannot be used again. For a long function, write `{ reason, matches: n }` in place of the reason: the allowance then covers exactly `n` matches, and a new one beside them fails.
- **`baseline`** makes the fence a ratchet: `{ file: count }` for the known violations. The count must equal the tree. A new or grown one is fixed; a shrunk or gone one is lowered in the same commit. A baseline that only one test reads stays in the test. One that a second reader needs goes in `architecture/`.
- **`catches` and `passes`** are source the fence must catch and source it must let through. Neither may be empty: a fence with no planted case does not compile. Each `catches` sample is also tried after a string that holds a glob, where it must still be caught, and inside a comment, where it must not.

**A test that reads source and is no fence** fails `__tests__/unit/architecture/gate-hygiene.test.ts`, which reads every test outside `web/`. A test reads source when it imports a shared walker (`source-tree`, `import-graph`, `web-gate`, `web-source-gates`, `layer-map` or `module-state`), or reads a code file by a path under `lib/`, `server/`, `migrations/` or `packages/`. The path may be a literal, a template, a sum or a `join` or `resolve`, go through a constant of the test, or start from `__dirname`. A graph test, a test over live objects or a registry test keeps its own form: give the reason in `OTHER_FORM` of that test. The tests written before the helper are debts, listed in `architecture/gate-hygiene.json`. That list only shrinks. Never add a new test to it. When you rework one of them, move it onto `defineFence` and take it off the list.

What holds for every test that reads source:

- **List files through [`__tests__/helpers/source-tree.ts`](../../__tests__/helpers/source-tree.ts)**, as `defineFence` does, never with your own `readdirSync` walk. `readSourceFiles({ roots, extensions?, includeTests?, exclude? })` returns `{ rel, abs, text }` for each file, and `listSourceFiles` returns only the repo-relative paths. The list comes from `git ls-files --cached --others --exclude-standard`, so `.gitignore` is the one ignore list (`node_modules`, `dist`, `coverage`, plugin installs and agent worktrees never appear) and a new file that is not yet staged is still scanned.
- **Never `git grep`.** It searches the text with its comments in, and each platform's `grep` reads a pattern its own way. The hygiene test refuses it.
- **Comments:** when a comment could match the pattern (a docblock naming the thing the fence forbids), run the text through `stripComments` (a fence's patterns already are). It blanks `//` and block comments outside strings, templates and regular expressions, and keeps the line breaks, so a failure can still cite a line number. For a stylesheet, use `stripCssComments`. Never remove comments with an expression or a line filter of your own: a private one takes the `/*` in a string such as `'Tools/*.tool.json'` for the start of a comment and blanks the code after it, so the fence passes over what it should catch. `__tests__/unit/architecture/gate-hygiene.test.ts` fails on a new one. Its short list of exceptions gives each one's reason. YAML, Dockerfiles and shell scripts are neither code nor CSS: drop their `#` lines, which the gate does not refuse.
- **The layer ratchet** (`__tests__/unit/architecture/layering.test.ts`) keeps its baseline in `architecture/baseline.json`, keyed by file edge, because ESLint reads it too ("Layers" in [platform.md](rules/platform.md#layers)).
- **Cost.** A grep-test reads thousands of files, and there are about a hundred of them: before 2026-12-14 they were a fifth of the unit suite's CPU time. `stripComments` keeps one answer per text for the life of a test file, so call it freely, but read the tree once and share it between cases. The fences of one test file share what they read. `buildImportGraph(roots, { emitted: true })` transpiles every file, about half a minute for the whole tree; it keeps each file's answer in `.cache/quilltap-tests/` (ignored by git), keyed by the file's content, and CI restores that folder.
- **One walker.** `__tests__/unit/helpers/source-tree.test.ts` fails if another test both walks a directory and reads source under `lib/`, `migrations/`, `packages/` or `plugins/`. A test that walks a temporary directory it built, or a folder that is not source, goes on that test's allowlist with a reason. A new grep-test is not an exception.

## Type-checking tests

Jest's SWC transform strips types without checking them, and `tsconfig.json` (what `npx tsc` checks) excludes `__tests__/` and `scripts/`. A second project, [`tsconfig.tests.json`](../../tsconfig.tests.json), checks them, and `npm run typecheck:tests` ([`scripts/typecheck-tests.mjs`](../../scripts/typecheck-tests.mjs)) runs it.

- **What it checks:** `__tests__/**`, `scripts/**/*.ts`, `web/scripts/**/*.ts`, `web/e2e/**/*.ts`, `jest.setup.ts`, `jest.integration.setup.ts` and the `.d.ts` files under `types/` and `lib/`, with the same settings as the app plus two that match what Jest runs: `@quilltap/plugin-sdk` and its three other entries resolve to their source under `packages/plugin-sdk/src/` (as Jest's `moduleNameMapper` does), and every file is a module (`moduleDetection: "force"`). An error counts in any file the check reads, including the parts of `lib/` and the plugins the tests import. It calls the compiler's API rather than `tsc`, which prints only the syntax errors when there are any, so a syntax error does not hide the type errors in other files.
- **The baseline:** [`scripts/typecheck-tests.baseline.json`](../../scripts/typecheck-tests.baseline.json) is empty (`{}`) since 2026-12-12: every test file type-checks. It held the errors the tests had when the check arrived, as `{ "<file>": { "TSnnnn": count } }`, with no line numbers, and the check passes only when the counts equal it exactly, so today any type error in a test fails it.
- **A new error** (any count above the baseline, or a file or code not in it) fails with `baseline N, now M`, every diagnostic of that code in that file, and "Fix the new error. The baseline only shrinks." Fix it; don't raise the baseline.
- **A fixed error** also fails: the baseline is stale. Run `npm run typecheck:tests -- --update` and commit the baseline with the fix. `--update` only lowers counts and removes entries; it refuses, writing nothing, if any count would rise or a new file or code would appear.
- **Moving a test file** is the one reason to raise an entry by hand: move its entry to the new path in the same commit, so the change is visible in review.
- **Where it runs:** `/commit` step 7, CI's Lint job and the release checklist's verify step. It is not part of `npm run lint`. It takes about 23 seconds cold and 4 seconds warm (`tsconfig.tests.tsbuildinfo`, ignored by git, keeps the incremental state).
- Every test file must type-check cleanly; the baseline is empty and stays empty. Never fix a test type error with `@ts-ignore`, `@ts-expect-error` or `any`. `@ts-expect-error` has one use: a test whose point is that a line does not compile, with the reason on the same line as the directive (`define-table.test.ts` and `fake-repositories.test.ts` have examples). Otherwise, type the mock (`jest.mocked`, `jest.fn<typeof fn>()`), build fixtures with the factories in `__tests__/unit/lib/fixtures/test-factories.ts`, and where a test passes a value the types forbid on purpose (a legacy or malformed shape), type it once as a named constant with a comment. How the baseline was burned down is in [the 4.17 gates spec](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/refactor-4-17-gates-and-tooling.md) §9.

## Running Tests

### NPM Scripts

```bash
# Run the unit suite, the integration suites, then the Angular app's specs
npm test

# Run the unit suite only (pass a path or pattern after --)
npm run test:unit

# Run tests in watch mode
npm run test:watch

# Run tests with coverage
npm run test:coverage

# Run specific test file
npm run test:unit -- search.service.test.ts

# Run one shard of four, as each CI runner does
npm run test:unit -- --shard=1/4

# Run tests matching pattern
npm run test:unit -- --testNamePattern="should parse query"

# Run integration tests
npm run test:integration

# Run the Angular app's specs (Vitest)
npm run test:web

# Type-check __tests__/ and scripts/ against the baseline
npm run typecheck:tests
```

### Pre-commit Hook

The `.githooks/pre-commit` hook runs no lint, tests or type-check. It has three steps:
1. Stops the Node processes running from this checkout (the dev server among them)
2. Stops watchman watching this repository
3. Refreshes `package-lock.json` (`npm install --package-lock-only`), regenerates the plugin manifest schema, rebuilds the plugins, and stages the lockfile, `package.json`, `README.md`, `packages/quilltap/package.json`, the schema and `plugins/`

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

The report covers `lib/` and `server/` (`collectCoverageFrom`); the Angular app's specs are not in it.

### Current Coverage Goals

Quilltap does not currently enforce coverage thresholds, allowing flexibility during rapid development. However, these informal targets guide our testing:

- **Critical paths** (services, API layer): Aim for 80-85%
- **Business logic** (utilities, repositories): Aim for 70-80%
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

## Troubleshooting

### Common Issues

#### ESM Module Errors

If you see "Cannot use import statement outside a module":

1. Check `jest.config.ts` has correct `transformIgnorePatterns`
2. Add the package to the transform ignore patterns if needed

#### `document is not defined` / `window is not defined`

Jest runs every test in node. Start one that needs the DOM with a `@jest-environment jsdom` docblock. A test of a component is a spec in `web/`, not a Jest test.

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

#### Specs That Pass Locally and Time Out on CI

The GitHub Actions runner is roughly two to three times slower than a developer Mac on jsdom tests. A spec with no margin passes on your machine and fails in CI.

1. **Wait for what the test is about, not for a time.** `vi.waitFor` around the check itself ends as soon as it passes. Wait for the list, the button or the answer a step needs before taking the step: a spec that picks from a select before its options have loaded passes on a fast machine only.
2. **Scope queries to the part of the tree the test is about.** Search inside the row, panel or toolbar, not the whole document.
3. **Count the async steps a wait stands for.** A debounced save, then a `PUT`, then a refetch, then a render is four; before you push a new spec, look at each wait and ask what has to happen first.

## Resources

### Internal References

- [jest.config.ts](../../jest.config.ts) - Jest configuration
- [jest.setup.ts](../../jest.setup.ts) - Global mocks and setup
- [test-factories.ts](../../__tests__/unit/lib/fixtures/test-factories.ts) - Test data factories
- [fake-repositories.ts](../../__tests__/helpers/fake-repositories.ts) - The stand-in for the repositories
- [real-instance.ts](../../__tests__/helpers/real-instance.ts) and [real-instance-mocks.ts](../../__tests__/helpers/real-instance-mocks.ts) - A real instance, and the mocks it needs
- [job-replay.ts](../../__tests__/helpers/job-replay.ts) - A handler in the job child on a real instance, and its writes applied by the parent
- [locked-database.ts](../../__tests__/helpers/locked-database.ts) - A real instance's database that can be read and not written
- [sqlite-fault.ts](../../__tests__/helpers/sqlite-fault.ts) - Errors as the SQLite driver throws them, and the errors a repository's read makes of them
- [failing-writes.ts](../../__tests__/helpers/failing-writes.ts) - `fillDiskAt(text)`: a real file on a disk that fills up when half of that text is written; `afterSync(isNow, act)`: do something between a write that landed and its writer's next step
- [repository-calls.ts](../../__tests__/helpers/repository-calls.ts) - Whether a call in the source is a repository's, and whether it reads or writes
- [mock-repositories.ts](../../__tests__/unit/lib/fixtures/mock-repositories.ts) - Repository mocks (retired)
- [__tests__/unit/](../../__tests__/unit/) - Example unit tests

### External Resources

- [Jest Documentation](https://jestjs.io/docs/getting-started)
- [Vitest](https://vitest.dev/guide/) and [Angular testing](https://angular.dev/guide/testing)
- [Jest Matchers](https://jestjs.io/docs/expect)
- [Testing Best Practices](https://testingjavascript.com/)

---

**Last Updated**: 2026-12-24  
**Maintainer**: Foundry-9 LLC
