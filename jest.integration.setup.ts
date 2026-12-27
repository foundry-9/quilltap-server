// Integration-suite setup, after jest.setup.ts (jest.integration.config.ts).
//
// The integration suites want the real SQLite driver throughout. The root
// `__mocks__/better-sqlite3.ts` mocks the node module of its name
// automatically, ahead of moduleNameMapper, and the CLI falls back to a bare
// `better-sqlite3` where its own node_modules is not installed (CI): in-process
// CLI code then read empty pragma results there and passed locally (#572).
// Turn the stand-in off here; a suite that wants its own `jest.mock` factory
// still sets one, and that wins.
jest.unmock('better-sqlite3')

// The scanner remembers for an hour each closed file whose index entry went, by
// its text and its inode number, to know it again under another name
// (`lib/mount-index/hard-link-names.ts`). The suites write the same few texts in
// every test and delete each test's folders, so a later test's new file could be
// handed the inode number of an earlier test's closed one and was then indexed
// as closed, now and then (#1167). A test starts with nothing remembered.
afterEach(() => {
  const { createCache } = jest.requireActual<typeof import('@/lib/utils/cache')>('@/lib/utils/cache')
  createCache('mount-index.closed-entries-gone').clear()
})
