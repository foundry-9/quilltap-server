/**
 * A list of job statuses has a name (`lib/schemas/job-status-sets.ts`), so a
 * reader picks what it means and cannot forget that a FAILED job waits for its
 * retry. The fence fails on one written by hand, in an array or in SQL.
 */

import ts from 'typescript'

import {
  CLAIMABLE,
  FINISHED,
  QUEUED_OR_RUNNING,
  RUNNING,
  UNFINISHED,
  WAITING,
} from '@/lib/schemas/job-status-sets'
import { BackgroundJobStatusEnum } from '@/lib/schemas/types'
import { defineFence, hitAt, type FenceFile, type Hit } from '../../helpers/fence'

const STATUSES: ReadonlySet<string> = new Set(BackgroundJobStatusEnum.options)

/** The strings an array holds, through spreads, conditions and casts. A list inside a spread is a list of its own. */
function stringsOf(node: ts.Expression): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text]
  if (ts.isSpreadElement(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) {
    return stringsOf(node.expression)
  }
  if (ts.isConditionalExpression(node)) return [...stringsOf(node.whenTrue), ...stringsOf(node.whenFalse)]
  return []
}

/** `EMBEDDED` is a status of `embedding_status`, whose list shares two words with this one. */
const isJobStatusList = (words: readonly string[]): boolean =>
  words.some((word) => STATUSES.has(word)) && !words.includes('EMBEDDED')

function statusLists(file: FenceFile): Hit[] {
  const hits: Hit[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isArrayLiteralExpression(node) && isJobStatusList(node.elements.flatMap(stringsOf))) {
      hits.push(hitAt(file, node.getStart(), node.getWidth()))
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast())
  for (const match of file.code.matchAll(/\bIN\s*\(([^()]*)\)/gi)) {
    if (isJobStatusList([...match[1].matchAll(/'(\w+)'/g)].map((word) => word[1]))) {
      hits.push(hitAt(file, match.index, match[0].length))
    }
  }
  return hits.sort((a, b) => a.line - b.line)
}

defineFence({
  name: 'job status sets',
  door: 'a named set of lib/schemas/job-status-sets.ts, chosen by what the question means',
  roots: ['lib', 'server'],
  sees: ['lib/schemas/job-status-sets.ts', 'lib/background-jobs/queue-service.ts', 'server/routes/v1/memories/route.ts'],
  find: statusLists,
  allowed: {
    'lib/schemas/job-status-sets.ts': 'the sets themselves are here',
    'lib/schemas/job.types.ts': 'the enum that names every status',
  },
  // S4.P13 decides each of these and empties the list. Those that leave FAILED
  // out are marked; the others ask for something no set names.
  baseline: {
    // Two in-flight counts of the memory cards (FAILED left out).
    'server/routes/v1/memories/route.ts': 2,
    // The in-flight count of the summaries card (FAILED left out).
    'server/routes/v1/system/conversation-summaries/route.ts': 1,
    // The three `absorbs` rules and the embedding batch's list and its held jobs (FAILED left out);
    // the wait for a turn's other jobs (PENDING left out); a turn's completed jobs; a chat's held portraits.
    'lib/background-jobs/queue-service.ts': 8,
    // The chats a rebuild skips because their job is there (FAILED left out).
    'lib/background-jobs/handlers/memory-regenerate-all.ts': 1,
    // The chats with a fold catch-up in hand (FAILED left out).
    'lib/background-jobs/maintenance/fold-catchup.ts': 1,
    // `findActiveByType`, `findPendingForChat` and the two active counts (FAILED left out);
    // `cancel`, which leaves out PAUSED.
    'lib/database/repositories/background-jobs.repository.ts': 5,
    // The Almanack's two figures of jobs in trouble: FAILED and DEAD.
    'lib/tools/almanack/phase3-ledgers.ts': 2,
  },
  catches: [
    "const active = await jobs.findAbsorbers('TITLE_UPDATE', ['PENDING', 'PROCESSING'])",
    "const open = new Set<string>(['FAILED'])",
    "const some = [...(running ? ['PROCESSING' as const] : [])]",
    "const some = ['PENDING' as BackgroundJobStatus, other]",
    "const rows = db.prepare(`SELECT id FROM background_jobs WHERE \"status\" IN ('PENDING', 'FAILED')`)",
    "const rows = db.prepare(\"SELECT id FROM background_jobs WHERE status not in ('COMPLETED','DEAD')\")",
  ],
  passes: [
    "const jobs = await repo.findAbsorbers('TITLE_UPDATE', QUEUED_OR_RUNNING)",
    "const running = await repo.findWindow('PROCESSING')",
    "const columns = [{ key: 'pending', status: 'PENDING' }]",
    "const EmbeddingStatusEnum = z.enum(['PENDING', 'EMBEDDED', 'FAILED'])",
    "const sql = `SELECT id FROM background_jobs WHERE status IN (${marks})`",
  ],
})

describe('the sets', () => {
  it('put every status on one side: it can still run, or it is finished', () => {
    expect([...UNFINISHED, ...FINISHED].sort()).toEqual([...BackgroundJobStatusEnum.options].sort())
  })

  it('count a failed job among the waiting, and a paused or held one only among the unfinished', () => {
    for (const set of [CLAIMABLE, WAITING, QUEUED_OR_RUNNING, UNFINISHED]) expect(set).toContain('FAILED')
    expect([...QUEUED_OR_RUNNING].sort()).toEqual([...WAITING, ...RUNNING].sort())
    expect(UNFINISHED.filter((status) => !QUEUED_OR_RUNNING.includes(status)).sort()).toEqual(['HELD', 'PAUSED'])
  })
})
