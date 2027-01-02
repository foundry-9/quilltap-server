/**
 * The Disguises' fences (disguises spec, "Tests"): one binder of the folder
 * store, one writer of `Disguises/` files, one door for the link policy, and a
 * location that publishes `disguises` on every write and never on a read.
 */

import ts from 'typescript'

import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

const SOURCE = ['lib', 'server', 'web/src', 'packages'] as const
const SEES = ['lib/disguises/vault-writes.ts', 'server/main.ts', 'web/src/app/app.ts'] as const

defineFence({
  name: 'the disguise store',
  door: 'the store bound in lib/disguises/vault-writes.ts',
  roots: SOURCE,
  sees: SEES,
  find: (file) =>
    file.code.includes('createItemFolderStore')
      ? [...file.code.matchAll(/createItemFolderStore<DisguiseRecord>|kind: .disguises.,/g)].map((m) => hitAt(file, m.index, m[0].length))
      : [],
  allowed: { 'lib/disguises/vault-writes.ts': 'the door itself' },
  catches: [
    'const store = createItemFolderStore<DisguiseRecord>(config)',
    "const store = createItemFolderStore({ kind: 'disguises', folder })",
  ],
  passes: ["publish({ kind: 'disguises', id })", "const store = createItemFolderStore<AtlasEntry>({ kind: 'atlas', folder })"],
})

defineFence({
  name: 'disguise files',
  door: 'the disguise location (lib/disguises/location.ts)',
  roots: SOURCE,
  sees: SEES,
  find: /(?:create|update|delete)Disguises?(?:Many)?InMount/,
  allowed: {
    'lib/disguises/vault-writes.ts': 'defines the writers',
    'lib/disguises/location.ts': 'the door itself',
    'lib/startup/settle-legacy-file-references.ts':
      "re-addresses portraits at start-up through the writer's guarded update, as it does for every item family",
  },
  catches: ['await updateDisguiseInMount(mountPointId, id, patch)', 'await updateDisguisesManyInMount(mountPointId, plans)'],
  passes: ['await location.update(id, patch)'],
})

defineFence({
  name: 'item projection in the Disguises',
  door: 'the store bound in lib/disguises/vault-writes.ts',
  roots: ['lib/disguises'],
  sees: ['lib/disguises/vault-writes.ts'],
  find: /projectArrayIntoVaultFolder\(/,
  catches: ['await projectArrayIntoVaultFolder(mountPointId, folder, items)'],
  passes: ['const store = createItemFolderStore<DisguiseRecord>(config)'],
})

defineFence({
  name: 'policyFromContent',
  door: 'the readers of lib/doc-edit/document-policy.ts, which take the link',
  roots: SOURCE,
  sees: SEES,
  find: /policyFromContent\(/,
  allowed: { 'lib/doc-edit/document-policy.ts': 'the door itself' },
  catches: ['const policy = policyFromContent(text)'],
  passes: ['const policy = await policyOfLink(link)'],
})

defineFence({
  name: 'policyFromContent handed on',
  door: 'the readers of lib/doc-edit/document-policy.ts: the index does not export this one',
  roots: ['lib/doc-edit/index.ts'],
  sees: ['lib/doc-edit/index.ts'],
  find: /policyFromContent/,
  catches: ["export { policyFromContent } from './document-policy'"],
  passes: ["export { parsePolicy } from './document-policy'"],
})

defineFence({
  name: 'disguises and embeddings',
  door: 'nothing: a disguise is never embedded',
  roots: ['lib/disguises/vault-writes.ts'],
  sees: ['lib/disguises/vault-writes.ts'],
  find: /embedding-scheduler|enqueueEmbedding|embedAfter\(/,
  catches: ["import { scheduleEmbedding } from '@/lib/mount-index/embedding-scheduler'", 'embedAfter(write)'],
  passes: ['const store = createItemFolderStore<DisguiseRecord>(config)'],
})

// Its one allowance must still match, so this also holds that the location has the writer.
defineFence({
  name: "the disguises topic's writer",
  door: 'the disguise location (lib/disguises/location.ts), which publishes on every write',
  roots: SOURCE,
  sees: SEES,
  find: /locationWriter\('disguises'/,
  allowed: { 'lib/disguises/location.ts': 'the door itself' },
  catches: ["const writer = locationWriter('disguises', where)"],
  passes: ["const writer = locationWriter('atlas', where)"],
})

defineFence({
  name: 'publishing from the disguise location',
  door: 'the kernel writer (locationWriter), which publishes once for each write',
  roots: ['lib/disguises/location.ts'],
  sees: ['lib/disguises/location.ts'],
  find: /publishRealtime\(/,
  catches: ["publishRealtime('disguises', id)"],
  passes: ["const writer = locationWriter('disguises', where)"],
})

defineFence({
  name: 'the outward brand',
  door: 'the outward door (lib/characters/outward/)',
  roots: SOURCE,
  sees: SEES,
  find: /as OutwardCharacter(?![A-Za-z])/,
  allowed: { 'lib/characters/outward/brand.ts': 'the one place that brands' },
  catches: ['return shown as OutwardCharacter'],
  passes: ['return cast as OutwardCharacterList', 'const shown: OutwardCharacter = brand(character)'],
})

defineFence({
  name: 'writes to the disguise ledger',
  door: 'wearing (lib/disguises/wear.ts); a seat that arrives is saved with its row (saveArrivingSeat)',
  roots: SOURCE,
  sees: SEES,
  find: /disguiseTimeline\.record\(/,
  allowed: {
    'lib/disguises/wear.ts': 'records what is put on or taken off',
  },
  catches: ['await repos.disguiseTimeline.record(entry)'],
  passes: ['const entries = await repos.disguiseTimeline.findByChatId(chatId)'],
})

// A seat and the disguise it arrives in are one change.
defineFence({
  name: 'ledger rows written with a seat or a chat',
  door: 'ChatsRepository.create, addParticipant and updateParticipant, which save the seat in the same transaction',
  roots: SOURCE,
  sees: [...SEES, 'lib/database/repositories/chats.repository.ts'],
  find: /(?<!function )\b(?:append|insert)DisguiseRows?\(/,
  allowed: {
    'lib/database/repositories/chats.repository.ts': { matches: 2, reason: 'saves a seat, or a chat, with its rows' },
    'lib/database/repositories/chat-disguise-timeline.repository.ts': { matches: 1, reason: 'record: a seat that is in the room already' },
  },
  catches: ['appendDisguiseRow(tx, row)', 'insertDisguiseRows(tx, rows)'],
  passes: ['export function appendDisguiseRow(tx: UnitOfWork) {}', 'await repos.chats.addParticipant(chatId, seat, { disguise: row })'],
})

defineFence({
  name: 'ledger rows put in by themselves',
  door: 'the chat they belong to (ChatsRepository.create with `disguises`); a restore and an import write them after it',
  roots: SOURCE,
  sees: [...SEES, 'lib/backup/restore/restore.ts'],
  find: /disguiseTimeline\.upsertRows\(/,
  allowed: {
    'lib/backup/restore/restore.ts': 'puts back the rows of a backup, after their chats',
    'lib/import/quilltap-import/import-disguise-timeline.ts': 'puts in the rows of a bundle, after their chats',
  },
  catches: ['await repos.disguiseTimeline.upsertRows(rows)'],
  passes: ['await repos.chats.create(chat, { id, disguises: rows })'],
})

defineFence({
  name: 'a new seat saved without asking what it wears',
  door: 'prepareArrival, then saveArrivingSeat (lib/chat/opening/arrival.ts)',
  roots: ['lib', 'server'],
  exclude: ['lib/database/repositories'],
  sees: ['lib/chat/apply-chat-merge.ts', 'server/main.ts'],
  find: (file) => [...file.code.matchAll(/\.addParticipant\(/g)]
    .filter((m) => !/saveArrivingSeat\([^;]*$/.test(file.code.slice(0, m.index)))
    .map((m) => hitAt(file, m.index, m[0].length)),
  catches: ['const saved = await repos.chats.addParticipant(chatId, seat)', 'saveArrivingSeat(id, prepared, save); await repos.chats.addParticipant(id, seat)'],
  passes: ['await saveArrivingSeat(id, prepared, (dressed) => repos.chats.addParticipant(id, seat, dressed))'],
})

defineFence({
  name: 'a seat saved with nothing prepared',
  door: 'prepareArrival, whose answer is handed on as `prepared`',
  roots: ['lib', 'server'],
  sees: ['lib/chat/apply-chat-merge.ts', 'server/main.ts'],
  find: /\bsaveArrivingSeat\(\s*[^,()]+,(?!\s*prepared,)/,
  catches: ['await saveArrivingSeat(chatId, { row: null }, save)', 'saveArrivingSeat(chatId, nothing as never, save)'],
  passes: ['await saveArrivingSeat(chatId, prepared, save)'],
})

defineFence({
  name: 'a seat made present beside its door',
  door: 'prepareArrival, then saveArrivingSeat (lib/chat/opening/arrival.ts)',
  roots: ['lib', 'server'],
  exclude: ['lib/database/repositories'],
  sees: ['server/routes/v1/chats/[id]/actions/participants.ts', 'server/main.ts'],
  find: (file) => (/\.updateParticipant\(/.test(file.code)
    ? [...file.code.matchAll(/\bstatus: '(?:active|silent)'/g)].map((m) => hitAt(file, m.index, m[0].length))
    : []),
  allowed: {
    'server/routes/v1/chats/[id]/actions/participants.ts': { matches: 1, reason: 'the returning seat, which goes through the door' },
    'server/routes/v1/chats/[id]/helpers.ts': { matches: 1, reason: 'the new seat, which goes through the door' },
  },
  catches: [
    "await repos.chats.updateParticipant(chatId, id, { status: 'active', removedAt: null })",
    "await repos.chats.updateParticipant(chatId, id, { status: 'silent', removedAt: null })",
  ],
  passes: ["await repos.chats.updateParticipant(chatId, id, { connectionProfileId })", "const seat = { status: 'active' }"],
})

// An earlier version sends a stored prompt as it stands, so what it was built from takes it along.
defineFence({
  name: 'stored prompts written past their door',
  door: 'the compiler, which fills them, and the repositories, which drop them with what they were built from',
  roots: ['lib', 'server'],
  sees: ['lib/services/system-prompt-compiler/compiler.ts', 'server/main.ts'],
  find: /(?:\{|,)\s*compiledIdentityStacks:|compiledIdentityStacks\s*=(?!=)|\.storeIdentityStacks\(/,
  allowed: {
    'lib/services/system-prompt-compiler/compiler.ts': 'fills them, and drops one it cannot compile',
    'lib/database/repositories/chats.repository.ts': 'drops them with a change of the seats or the scene',
    'lib/database/repositories/chat-disguise-timeline.repository.ts': 'drops them with a change of face',
    'lib/schemas/chat.types.ts': 'declares the column of the chat',
    'lib/background-jobs/maintenance/collapse-stale-chat-caches.ts': 'drops those of a stale chat',
  },
  catches: ['await repos.chats.update(id, { compiledIdentityStacks: stacks })', 'chat.compiledIdentityStacks = null'],
  passes: ['if (chat.compiledIdentityStacks === null) return', 'const stacks = getCompiledIdentityStack(chat, id)'],
})

defineFence({
  name: 'held mail',
  door: 'the Post Office (lib/post-office/held-mail.ts)',
  roots: SOURCE,
  exclude: ['lib/database/repositories', 'lib/backup', 'lib/export', 'lib/import'],
  sees: ['lib/post-office/held-mail.ts', 'server/main.ts', 'web/src/app/app.ts'],
  find: [/repos\(\)\.heldMail/, /repos\.heldMail/, /\.heldMail\./],
  allowed: { 'lib/post-office/held-mail.ts': 'the door itself' },
  catches: ['const held = repos.heldMail', 'await getRepositories().heldMail.create(letter)'],
  passes: ['const held = await readHeldMail(chatId)'],
})

defineFence({
  name: 'reads of the disguise ledger',
  door: 'the outward door (lib/characters/outward/)',
  roots: SOURCE,
  exclude: ['lib/characters/outward', 'lib/disguises', 'lib/post-office'],
  sees: ['lib/chat/speaker-names.ts', 'server/main.ts', 'web/src/app/app.ts'],
  find: /from '(?:@\/lib\/disguises|\.)\/ledger-loader'/,
  allowed: {
    'lib/chat/speaker-names.ts': 'names each line by who the speaker appeared to be',
    'lib/memory/extraction/context.ts': 'not a prompt path: the extraction context',
    'lib/chat/opening/arrival.ts': 'not a prompt path: a character arrives',
    'lib/chat/opening/cast.ts': 'not a prompt path: the casting of a new chat',
    'lib/chat/opening/defaults.ts': 'not a prompt path: the casting defaults',
  },
  catches: ["import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader'"],
  passes: ["import { loadOutwardCast } from '@/lib/characters/outward'"],
})

defineFence({
  name: 'the ledger reader under another name',
  door: 'loadDisguiseLedger by its own name, so that the fence on its readers sees each one',
  roots: SOURCE,
  sees: SEES,
  find: /loadDisguiseLedger as /,
  catches: ["export { loadDisguiseLedger as loadLedger } from './ledger-loader'"],
  passes: ["import { loadDisguiseLedger } from './ledger-loader'"],
})

defineFence({
  name: 'building a cast',
  door: 'loadOutwardCast (lib/characters/outward/)',
  roots: SOURCE,
  exclude: ['lib/characters/outward', 'lib/disguises'],
  sees: ['lib/chat/speaker-names.ts', 'server/main.ts', 'web/src/app/app.ts'],
  find: /buildOutwardCast\(/,
  catches: ['const cast = buildOutwardCast(characters, ledger)'],
  passes: ['const cast = await loadOutwardCast(chatId)'],
})

/** The arguments of `call` that answer for a failure: a `.catch()` handler, the second of a `.then()`, the fallback of `readOr`. */
function answersForFailure(call: ts.CallExpression): readonly ts.Expression[] {
  const { expression, arguments: args } = call
  if (ts.isIdentifier(expression)) return expression.text === 'readOr' ? args.slice(0, 1) : []
  if (!ts.isPropertyAccessExpression(expression)) return []
  if (expression.name.text === 'catch') return args
  return expression.name.text === 'then' ? args.slice(1) : []
}

/** Each `EMPTY_DISGUISE_LEDGER`, or a ledger built from no rows, inside a catch clause or an answer for a failure. */
function emptyLedgersInCatches(file: FenceFile): Hit[] {
  if (!file.code.includes('EMPTY_DISGUISE_LEDGER') && !file.code.includes('buildDisguiseLedger')) return []
  const hits: Hit[] = []
  const visit = (node: ts.Node, caught: boolean): void => {
    const empty =
      (ts.isIdentifier(node) && node.text === 'EMPTY_DISGUISE_LEDGER') ||
      (ts.isCallExpression(node) && /^buildDisguiseLedger\(\s*\[\s*\]\s*\)$/.test(node.getText()))
    if (caught && empty) hits.push(hitAt(file, node.getStart(), node.getWidth()))
    const answers = ts.isCallExpression(node) ? answersForFailure(node) : []
    ts.forEachChild(node, (child) =>
      visit(child, caught || ts.isCatchClause(node) || answers.includes(child as ts.Expression)))
  }
  visit(file.ast(), false)
  return hits
}

// A chat whose disguises could not be read is not a chat without any (L004).
defineFence({
  name: 'an empty ledger answered from a catch',
  door: 'nothing: loadDisguiseLedger throws, and so does whoever asked it',
  roots: SOURCE,
  sees: ['lib/disguises/ledger-loader.ts', 'server/main.ts', 'web/src/app/app.ts'],
  find: emptyLedgersInCatches,
  catches: [
    'try { return await read() } catch (error) { logger.warn("no"); return EMPTY_DISGUISE_LEDGER }',
    'const ledger = await loadDisguiseLedger(id).catch(() => EMPTY_DISGUISE_LEDGER)',
    'try { ledger = await read() } catch { ledger = buildDisguiseLedger([]) }',
    "const ledger = await readOr(EMPTY_DISGUISE_LEDGER, () => loadDisguiseLedger(id), 'nobody is disguised')",
    "const ledger = await readOr(buildDisguiseLedger([]), read, 'nobody is disguised')",
    'loadDisguiseLedger(id).then((ledger) => ledger, () => EMPTY_DISGUISE_LEDGER)',
    'read().then(undefined, () => buildDisguiseLedger([]))',
  ],
  passes: [
    'if (!chatId) return EMPTY_DISGUISE_LEDGER',
    'try { return EMPTY_DISGUISE_LEDGER } catch (error) { throw error }',
    'casting.then(() => EMPTY_DISGUISE_LEDGER)',
    "readOr(null, async () => cast(EMPTY_DISGUISE_LEDGER), 'the notice is not posted')",
    'try { await read() } catch { ledger = buildDisguiseLedger(rowsInHand) }',
  ],
})
