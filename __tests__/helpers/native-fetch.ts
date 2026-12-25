/**
 * Give a test file Node's own `fetch` back.
 *
 * `jest.setup.ts` puts a mock on `global.fetch`, so a test that talks to a real
 * server on 127.0.0.1 has none. Import this before anything that reads the
 * fetch globals when it loads (the MCP SDK's server does).
 */

import vm from 'node:vm'

// Jest runs a test file in a context of its own; the main one is untouched
for (const name of ['fetch', 'Request', 'Response', 'Headers']) {
  Object.defineProperty(globalThis, name, {
    value: vm.runInThisContext(name),
    writable: true,
    configurable: true,
  })
}
