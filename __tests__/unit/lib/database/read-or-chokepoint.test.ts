/**
 * `readOr` (`lib/database/repositories/read-or.ts`) is the one way to prefer an
 * empty answer over a failed read (refactor 5.1, S1 §5.4). These fences say
 * where, for what and how often. A listing, a name beside a row, one card of a
 * page, an optional section of a prompt may opt out. Whatever feeds a write, a
 * delete or a decision may not.
 */

import ts from 'typescript'

import READ_OR from '../../../../architecture/read-or.json'
import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'
import { kindOfMethod, nodesWhere, repositoryMethodCalled } from '../../../helpers/repository-calls'

const DOOR = 'lib/database/repositories/read-or.ts'
const ROOTS = ['lib', 'server', 'migrations'] as const

const isReadOr = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'readOr'

const callsIn = (file: FenceFile): ts.CallExpression[] =>
  file.text.includes('readOr') ? (nodesWhere(file.ast(), isReadOr) as ts.CallExpression[]) : []

const hit = (file: FenceFile, node: ts.Node): Hit => hitAt(file, node.getStart(), node.getWidth())

function hasReason(call: ts.CallExpression): boolean {
  const why = call.arguments[2]
  return why !== undefined && ts.isStringLiteralLike(why) && why.text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length >= 3
}

function writes(call: ts.CallExpression): boolean {
  const read = call.arguments[1]
  return read !== undefined && nodesWhere(read, (node) => {
    const method = repositoryMethodCalled(node)
    return method !== null && kindOfMethod(method) === 'write'
  }).length > 0
}

defineFence({
  name: 'a readOr says why',
  door: 'a third argument that is a string literal of three words or more: what is shown without the answer',
  roots: ROOTS,
  sees: [DOOR],
  find: (file) => callsIn(file).filter((call) => !hasReason(call)).map((call) => hit(file, call)),
  catches: [
    'const names = await readOr([], () => repos.tags.findAll())',
    "const names = await readOr([], () => repos.tags.findAll(), 'no names')",
    'const names = await readOr([], () => repos.tags.findAll(), why)',
  ],
  passes: ["const names = await readOr([], () => repos.tags.findAll(), 'the list goes on without names')"],
})

defineFence({
  name: 'a readOr holds no write',
  door: 'the write on its own: a write that failed is not an answer',
  roots: ROOTS,
  sees: [DOOR],
  find: (file) => callsIn(file).filter(writes).map((call) => hit(file, call)),
  catches: [
    "await readOr(null, () => repos.chats.update(id, { title }), 'the title stays as it was')",
    "await readOr(null, async () => { await getRepositories().chats.setTurnMode(id, mode) }, 'the mode stays as it was')",
  ],
  passes: [
    "await readOr(null, () => repos.chats.findById(id), 'the card goes on without its chat')",
    "await readOr(null, async () => { seen.add(id); return repos.chats.findById(id) }, 'the card goes on without its chat')",
  ],
})

/** `getInstanceSettings({ require: … })`: the caller has said that no default will do. */
function requiresPreferences(call: ts.CallExpression): boolean {
  const read = call.arguments[1]
  return read !== undefined && nodesWhere(read, (node) =>
    ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'getInstanceSettings' && node.arguments.length > 0,
  ).length > 0
}

defineFence({
  name: 'no readOr around preferences that are required',
  door: 'either: `getInstanceSettings({ require })` alone, whose failure stops the caller, or `readOr` around `getInstanceSettings` with nothing required',
  roots: ROOTS,
  sees: [DOOR, 'lib/chat/opening/arrival.ts'],
  find: (file) => callsIn(file).filter(requiresPreferences).map((call) => hit(file, call)),
  catches: ["await readOr(null, () => getInstanceSettings({ require: ['conciergeSettings'] }), 'the picture goes on without them')"],
  passes: [
    "await readOr(null, getInstanceSettings, 'the title is kept without a new background')",
    "await readOr(null, () => getInstanceSettings(), 'the title is kept without a new background')",
  ],
})

defineFence({
  name: 'no readOr where the answer decides',
  door: 'a plain read, whose failure stops the job, the archive or the start-up step',
  roots: [
    'lib/background-jobs', 'lib/memory', 'lib/backup', 'lib/export', 'lib/import', 'lib/startup',
    'lib/instance-settings', 'migrations',
  ],
  sees: ['lib/memory/retire.ts', 'lib/instance-settings/index.ts'],
  find: (file) => callsIn(file).map((call) => hit(file, call)),
  allowed: {
    'lib/background-jobs/handlers/autonomous-room-announce.ts': { matches: 1, reason: 'the names in the banner of a run that has begun and has its turn queued: a throw would report the start as failed' },
    'lib/background-jobs/handlers/autonomous-room-turn.ts': { matches: 1, reason: 'the room after its turn: the reply is in the batch, which a throw would drop. The run stops there, and the schedule tick goes on with it' },
    'lib/background-jobs/handlers/story-background.ts': { matches: 1, reason: 'whether the project shows the picture too: it is painted, paid for and in the batch, which a throw would drop' },
    'lib/export/ndjson-writer.ts': { matches: 2, reason: 'the label of an API key and the number of a project\'s files: hints beside the record, and none of them the person\'s data' },
    'lib/import/sillytavern-import-service.ts': { matches: 6, reason: 'read once the chat and its lines are saved, for the answer, the title and the memory tasks: a throw would report the import as failed and have the person make it twice' },
    'lib/memory/extraction/context.ts': { matches: 1, reason: 'how many model calls are made at once: it decides nothing about what is read or kept, and without it every extraction would fail over a dial' },
  },
  catches: ["const chat = await readOr(null, () => repos.chats.findById(id), 'the sweep goes on without it')"],
  passes: ['const chat = await repos.chats.findById(id)'],
})

defineFence({
  name: 'every readOr is counted',
  door: 'a plain read; or, for a listing or a decoration, raise the number of the file in architecture/read-or.json',
  roots: ROOTS,
  sees: [DOOR],
  find: (file) => callsIn(file).map((call) => hit(file, call)),
  baseline: READ_OR.calls,
  catches: ["const names = await readOr([], () => repos.tags.findAll(), 'the list goes on without names')"],
  passes: ['export async function readOr<T>(fallback: T, read: () => Promise<T>, why: string): Promise<T> { return read() }'],
})
