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
