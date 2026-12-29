/**
 * A change to a memory digest leaves its `Commonplace/` file owed (refactor 5.1,
 * S14.P30, L419). Whoever writes to memory rows does it in `whileDigestsChange`
 * (`lib/memory/commonplace-owed.ts`) and calls `owe` in the same function, or is
 * listed here with why no digest, or nothing its file says, can change.
 *
 * Not read: the writes of link, member and access columns, which are in no file,
 * and those inside the repository.
 */

import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../helpers/fence'

const WRITE =
  /\b(?:memories|memoryIndex)\s*\.\s*(?:create|update|updateForCharacter|restoreStrippedFields|bulkDeleteUnsafe|incrementReinforcement|appendReinforcementFootnotes|upsert|setTier|demote|updateTierWhereDemotable)\s*\(/g
const OWES = /\bowe\s*\(/g

/** The writes in a function that never says what it leaves owed. */
function writesNotOwed(file: FenceFile): Hit[] {
  const at = (pattern: RegExp) => [...file.code.matchAll(pattern)].map((match) => ({ match, within: enclosingFunction(file, match.index) }))
  const owing = new Set(at(OWES).map(({ within }) => within))
  return at(WRITE)
    .filter(({ within }) => !owing.has(within))
    .map(({ match, within }) => ({ ...hitAt(file, match.index, match[0].length), within }))
}

defineFence({
  name: 'a digest changed without its Commonplace file being owed',
  door: '`whileDigestsChange` (lib/memory/commonplace-owed.ts), and call `owe` in the function that writes',
  roots: ['lib', 'server'],
  exclude: ['lib/database/'],
  sees: [
    'lib/memory/retire.ts',
    'lib/memory/restore-stripped.ts',
    'lib/memory/admission/consolidation-writes.ts',
    'lib/memory/admission/update-memory.ts',
    'lib/memory/admission/admit.ts',
    'lib/import/quilltap-import/import-entities.ts',
  ],
  find: writesNotOwed,
  allowed: {
    // The caller owes.
    'lib/memory/admission/admit.ts#applyAction':
      { matches: 2, reason: 'its one caller for a row that is there already, applyDecision, owes; an insert is no digest' },
    'lib/memory/admission/apply.ts#applyFold':
      { matches: 3, reason: 'applyDecision owes for a digest; the near-duplicate fold takes extracted rows alone' },
    'lib/memory/admission/apply.ts#raiseImportance': { matches: 1, reason: 'called by applyAction alone, whose caller owes' },
    'lib/memory/index-store/memory-index.ts#upsert': { matches: 2, reason: 'the index itself: what goes in beside a vector is its caller\'s' },
    // Never a digest.
    'lib/memory/index-store/memory-index.ts#demote': { matches: 1, reason: 'the statement takes extracted rows only' },
    'lib/memory/maintenance/apply-tiers.ts#demoteUnderCapOnHost': { matches: 1, reason: 'a demotion, which never takes a digest' },
    'lib/memory/admission/apply.ts#insertRow': { matches: 1, reason: 'a new memory from a chat or a person, never a digest' },
    'lib/memory/admission/staleness-writes.ts#supersedeStaleMemoriesOnHost':
      { matches: 1, reason: 'extracted rows only: staleMoveSkipReason refuses a digest' },
    'lib/memory/retire.ts#scrubDigestLinks': { matches: 1, reason: 'members left behind by a digest, cold already' },
    // A digest perhaps, and nothing its file says.
    'lib/memory/retire.ts#scrubDanglingMemoryLinks': { matches: 1, reason: 'cuts a link and writes each row the tier it has' },
    'lib/memory/admission/apply.ts#reembedRow': { matches: 1, reason: 'a vector alone, which no file states' },
    'lib/memory/index-store/backfill.ts': { matches: 1, reason: 'a vector alone, which no file states' },
    'lib/background-jobs/handlers/embedding-generate.ts': { matches: 1, reason: 'a vector alone, which no file states' },
    // The files travel with the rows.
    'lib/backup/restore/restore.ts': { matches: 1, reason: 'the files come from the same archive, and requireCommonplaceMirrorRewrite makes all of them due' },
  },
  catches: [
    `async function f(repos) { await repos.memories.updateForCharacter(holder, id, { content }) }`,
    `const f = async () => { await getRepositories().memories.create(row) }`,
    `async function f() { await memoryIndex.setTier(holder, ids, 'cold') }`,
    `async function f(owe) { owe(holder, subjects) }\nasync function g(repos) { await repos.memories.bulkDeleteUnsafe(holder, ids) }`,
  ],
  passes: [
    `async function f(repos) { await whileDigestsChange(async (owe) => { owe(holder, subjects); await repos.memories.bulkDeleteUnsafe(holder, ids) }) }`,
    `async function f(repos) { await repos.memories.markConsidered(holder, ids, now) }`,
    `async function f(repos) { await repos.tags.create(data) }`,
  ],
})

defineFence({
  name: 'a Commonplace file written past the list of owed ones',
  door: '`rewriteCommonplaceMirror` or `mirrorCommonplaceForSubjects` (lib/memory/commonplace-mirror.ts), which settle what they wrote',
  roots: ['lib', 'server'],
  sees: ['lib/memory/commonplace-mirror.ts', 'lib/file-storage/commonplace-digest-vault-bridge.ts'],
  find: /\b(?:writeCommonplaceDigestsToVault|startCommonplaceRound)\s*\(|['"]commonplace_files_owed_v1['"]/,
  allowed: {
    'lib/memory/commonplace-mirror.ts': { matches: 2, reason: 'the one writer of the files from the saved digests' },
    'lib/memory/commonplace-owed.ts': { matches: 2, reason: 'the list itself, and what settles it' },
    'lib/file-storage/commonplace-digest-vault-bridge.ts': { matches: 1, reason: 'defines the write, for the mirror alone' },
    'lib/instance-settings/keys.ts': { matches: 1, reason: 'the registry of setting keys' },
  },
  catches: [`await writeCommonplaceDigestsToVault({ holderCharacterId, files, updatedAt })`, `deleteInstanceSettingSync('commonplace_files_owed_v1')`],
  passes: [`await rewriteCommonplaceMirror(holderId, subjects)`],
})
