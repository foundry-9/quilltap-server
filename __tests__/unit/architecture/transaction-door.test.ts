/**
 * Who may open a transaction (refactor 5.1, S3.P4). One opened by hand lets
 * other work on the same connection write inside it, and be undone with it.
 */

import { defineFence } from '../../helpers/fence'

/** What takes a statement as its first argument. */
const RUNS = '(?:exec|prepare|rawQuery)\\s*(?:<[^>()]*>\\s*)?\\(\\s*'

defineFence({
  name: 'a transaction opened outside the unit of work',
  door: '`unitOfWork(target, who, (tx) => …)` (`lib/database/unit-of-work.ts`)',
  roots: ['lib', 'server'],
  sees: ['lib/database/unit-of-work.ts', 'lib/database/async-transaction.ts', 'lib/background-jobs/host/job-dispatcher.ts'],
  find: [
    /(?:\.|\[\s*['"`])transaction(?:['"`]\s*\])?\s*(?:<[^>()]*>\s*)?\(/,
    // A verb that begins or ends one: run as a statement, or kept to be run later.
    new RegExp(`${RUNS}['"\`]\\s*(?:begin|commit|end|rollback|savepoint|release)\\b`, 'i'),
    new RegExp(`(?<!${RUNS})(['"\`])\\s*(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT)(?:\\s[^'"\`]*)?;?\\s*\\1`),
  ],
  allowed: {
    'lib/database/unit-of-work.ts': { matches: 1, reason: 'the door itself' },
    'lib/tools/handlers/run-sql-handler.ts': { matches: 4, reason: 'the words a query of a character may not hold; it runs none of them' },
  },
  // Only shrinks. S3.P13 takes the mount-index and LLM-logs repositories',
  // S9.P10 to S9.P12 those of `lib/mount-index`, and S3.P18
  // `async-transaction.ts`.
  baseline: {
    'lib/database/async-transaction.ts': 3,
    'lib/database/repositories/doc-mount-chunks.repository.ts': 1,
    'lib/database/repositories/doc-mount-file-links.repository.ts': 10,
    'lib/database/repositories/doc-mount-link-aliases.repository.ts': 1,
    'lib/database/repositories/doc-mount-link-meta.repository.ts': 4,
    'lib/database/repositories/doc-mount-points.repository.ts': 2,
    'lib/database/repositories/group-character-members.repository.ts': 1,
    'lib/database/repositories/owner-doc-mount-links.repository.ts': 1,
    'lib/database/repositories/users.repository.ts': 1,
    'lib/files/link-meta-backfill.ts': 2,
    'lib/mount-index/delete-store-cascade.ts': 2,
    'lib/mount-index/orphan-store-reaper.ts': 1,
  },
  catches: [
    `db.transaction(() => work())()`,
    `const tx = db?.transaction((ids: string[]) => ids)`,
    `db.transaction<void>(() => {})`,
    `db['transaction'](() => {})`,
    `db.exec('BEGIN IMMEDIATE')`,
    `db.exec("commit;")`,
    `db.prepare(\`ROLLBACK\`).run()`,
    `db.exec('SAVEPOINT a')`,
    `const open = 'BEGIN IMMEDIATE'`,
  ],
  passes: [
    `// db.transaction(() => work()) and db.exec('BEGIN')`,
    `/** BEGIN IMMEDIATE, then COMMIT */`,
    `unitOfWork('main', 'x', (tx) => tx.db.prepare('SELECT 1').get())`,
    `withAsyncTransaction('main', 'x', work)`,
    `const trigger = 'CREATE TRIGGER a AFTER INSERT ON b BEGIN SELECT 1; END'`,
    `db.inTransaction`,
    `log.info('Commit the change')`,
    `stream.on('end', () => {})`,
  ],
})

defineFence({
  name: 'a transaction held open around awaited calls',
  door: '`unitOfWork`, whose body is synchronous; files, models and the network come before it or after it',
  roots: ['lib', 'server'],
  sees: ['lib/background-jobs/host/job-dispatcher.ts', 'lib/import/quilltap-import/import-entities.ts'],
  find: /(?<!function )\bwith(?:Async)?Transaction\s*(?:<[^>()]*>\s*)?\(/,
  allowed: {
    'lib/background-jobs/host/job-dispatcher.ts': { matches: 1, reason: 'the job applier, until its writes are synchronous (S3.P18)' },
    'lib/database/manager.ts': { matches: 1, reason: 'withTransaction, which the overwriting import calls' },
    'lib/import/quilltap-import/import-entities.ts': { matches: 1, reason: 'the overwriting chat import, until it is synchronous (S3.P17)' },
  },
  catches: [`await withAsyncTransaction('main', 'x', work)`, `await withTransaction<void>(async () => {})`],
  passes: [`export async function withTransaction<T>(fn: () => T) {}`, `unitOfWork('main', 'x', () => {})`],
})
