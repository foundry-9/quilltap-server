/**
 * Bug 65: the server's code never loads a migration module with a synchronous
 * `require()`. `migrations/lib/database-utils` is an async module in the
 * bundler's server graph, and a `require()` of one returns an exports object
 * whose body never ran, so every call throws. The version guard caught that and
 * let any version start, without a word. Jest resolves modules synchronously
 * and cannot reproduce it, so the source is searched instead.
 */

import { defineFence } from '../../../helpers/fence'

defineFence({
  name: 'migrations are loaded without a require',
  door: "`await import('@/migrations/…')`",
  roots: ['lib', 'server'],
  sees: ['lib/startup/version-guard.ts', 'lib/startup/daily-db-optimize.ts', 'lib/startup/phases/server.ts'],
  find: /\b\w*[rR]equire\(\s*(['"`])(?:@\/|(?:\.\.\/)+)migrations\b/,
  catches: [
    "const { getSQLiteDatabase } = require('@/migrations/lib/database-utils')",
    "const { MigrationRunner } = nodeRequire('../../migrations')",
  ],
  passes: ["const { getSQLiteDatabase } = await import('@/migrations/lib/database-utils')", "require('@/lib/logger')"],
})
