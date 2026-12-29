/**
 * The stored vectors are the default embedding profile's, at the settings it
 * has. Work that rewrites them in place from themselves asks, at each write,
 * whether that is still what it began with (refactor 5.1, S3.P4): a default
 * changed meanwhile makes longer vectors, and they would be cut.
 */

import fs from 'node:fs'
import path from 'node:path'

import ts from 'typescript'

import { OUTPUT_SETTINGS } from '@/lib/embedding/reapply-profile'

import { defineFence, hitAt, type FenceFile, type Hit } from '../../helpers/fence'
import { REPO_ROOT } from '../../helpers/source-tree'

const PASS = 'lib/embedding/reapply-profile.ts'

defineFence({
  name: 'stored vectors rewritten in place',
  door: `the re-apply pass (${PASS}), or an \`updateEmbedding\` of the repository for a vector that was just made`,
  roots: ['lib', 'server'],
  sees: [PASS, 'lib/startup/repair-text-embeddings.ts'],
  // A vector set to NULL is one cleared and not rewritten.
  find: /\bSET\s+\\?["'`]?embedding\\?["'`]?\s*=\s*[?:@$]/i,
  allowed: {
    [`${PASS}#rewritePage`]: { matches: 1, reason: 'the pass itself, which the second fence holds to its question' },
    'lib/startup/repair-text-embeddings.ts': {
      matches: 1,
      reason: 'changes the format of a vector stored as text and not its length, at start-up, before the job queue runs',
    },
  },
  catches: [
    'db.prepare(`UPDATE "${table}" SET embedding = ? WHERE id = ?`)',
    `db.prepare('UPDATE memories SET "embedding" = @vector')`,
  ],
  passes: [
    `db.prepare('UPDATE doc_mount_chunks SET embedding = NULL WHERE linkId = ?')`,
    `db.prepare('SELECT embedding FROM memories WHERE id = ?')`,
    `// UPDATE memories SET embedding = ?`,
  ],
})

/** Calls of a step of the pass that stand outside `whileStandard(…)`. */
function stepsOutsideTheQuestion(file: FenceFile): Hit[] {
  const hits: Hit[] = []
  const visit = (node: ts.Node, asked: boolean): void => {
    let inside = asked
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text
      if (name === 'whileStandard') inside = true
      if (!asked && (name === 'rewritePage' || name === 'vacuumIntoBackup' || name === 'unitOfWork')) {
        hits.push(hitAt(file, node.getStart(), node.getWidth()))
      }
    }
    ts.forEachChild(node, (child) => visit(child, inside))
  }
  visit(file.ast(), false)
  return hits
}

defineFence({
  name: 'a backup or a page of the re-apply pass that does not ask whether the standard still holds',
  door: '`whileStandard(database, what, profile, step)`, in the same file',
  roots: [PASS],
  sees: [PASS],
  find: stepsOutsideTheQuestion,
  catches: [
    `unitOfWork('main', 'x', ({ db }) => rewritePage(db, table, '', 4, true))`,
    `const path = await inTurn('main', () => vacuumIntoBackup(main, mainPath))`,
  ],
  passes: [
    `whileStandard('main', 'memories', profile, (now, who) => unitOfWork('main', who, ({ db }) => rewritePage(db)))`,
    `function rewritePage(db: Database) { return db }`,
  ],
})

it('the pass ends for the settings whose change queues a job of its own, and for no other', () => {
  const source = fs.readFileSync(path.join(REPO_ROOT, 'lib/profiles/routes/descriptors.ts'), 'utf8')
  const read = /function reembedAfterUpdate[\s\S]*?const \{([^}]+)\} = patch;/.exec(source)
  const settings = (read?.[1] ?? '').split(',').map((name) => name.trim()).filter((name) => name && name !== 'isDefault')
  expect(settings.sort()).toEqual([...OUTPUT_SETTINGS].sort())
})
