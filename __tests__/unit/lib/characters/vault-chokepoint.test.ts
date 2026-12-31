/**
 * The character vault chokepoint fence (refactor-character-repository-and-vault.md §7).
 *
 * The vault layout is described once, in `lib/characters/vault/layout.ts`. It
 * used to be spelled in nine places, each commented "mirrors the other", and
 * adding one enum touched seven server files. These fences keep it in one:
 *
 *   (a) only the vault module spells a character vault file path;
 *   (b) nothing outside it writes a layout file through the document store;
 *   (c) `writeCharacterVaultManagedFields` — the whole-character projection —
 *       has exactly its two sanctioned callers (never a raw row, #148);
 *   (d) no file hand-lists the managed fields as a literal set.
 */

import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

const SOURCE = ['lib', 'server', 'web/src'] as const
const VAULT_DIR = 'lib/characters/vault'
const SEES = ['lib/characters/kind.ts', 'server/main.ts', 'web/src/app/app.ts'] as const

/** The managed set mixes text fields with the vault's settings and sub-collections. */
const TEXT_FIELDS = ['identity', 'description', 'manifesto', 'personality', 'exampleDialogues', 'firstMessage', 'title']
const SETTINGS = [
  'talkativeness', 'systemPrompts', 'scenarios', 'metadata', 'pronouns', 'aliases', 'birthday',
  'canChooseOutfit', 'canDrawDiagrams', 'diagramStyle', 'kind', 'physicalDescription',
]

/**
 * Each list that names three text fields and three settings: a hand-kept copy of
 * the managed set. A list of text fields alone (a template scan, a wizard's field
 * picker) is a different concept and fine.
 */
function managedFieldLists(file: FenceFile): Hit[] {
  const hits: Hit[] = []
  for (const list of file.code.matchAll(/\[([^\[\]]{0,800})\]/g)) {
    const named = (fields: string[]) => fields.filter((field) => new RegExp(`['"]${field}['"]`).test(list[1])).length
    if (named(TEXT_FIELDS) >= 3 && named(SETTINGS) >= 3) hits.push(hitAt(file, list.index, list[0].length))
  }
  return hits
}

defineFence({
  name: 'character vault file paths',
  door: 'the constants of lib/characters/vault/paths.ts',
  roots: SOURCE,
  exclude: [VAULT_DIR],
  sees: SEES,
  find: /(['"])(?:properties\.json|metadata\.json|identity\.md|description\.md|manifesto\.md|personality\.md|example-dialogues\.md|physical-description\.md|physical-prompts\.json)\1/,
  // Other stores with their own layouts that happen to share a file name.
  allowed: {
    'lib/projects/project-store/schema.ts': { reason: "a project's own store layout", matches: 2 },
    'lib/groups/group-store/schema.ts': { reason: "a group's own store layout", matches: 2 },
  },
  catches: ["const PATH = 'properties.json'", 'await readDocument(mountPointId, "identity.md")'],
  passes: ['await readDocument(mountPointId, CHARACTER_IDENTITY_MD_PATH)', "const PATH = 'Knowledge/identity.md'"],
})

defineFence({
  name: 'character layout files written through the document store',
  door: 'the vault module (lib/characters/vault/write.ts)',
  roots: SOURCE,
  exclude: [VAULT_DIR],
  sees: SEES,
  find: /writeDatabaseDocument\(\s*[^,]+,\s*CHARACTER_(?:PROPERTIES_JSON|METADATA_JSON|IDENTITY_MD|DESCRIPTION_MD|MANIFESTO_MD|PERSONALITY_MD|EXAMPLE_DIALOGUES_MD|PHYSICAL_DESCRIPTION_MD|PHYSICAL_PROMPTS_JSON)_PATH\b/,
  catches: [
    'await writeDatabaseDocument(mountPointId, CHARACTER_IDENTITY_MD_PATH, text)',
    'await writeDatabaseDocument(\n  character.vaultId,\n  CHARACTER_PROPERTIES_JSON_PATH,\n  json,\n)',
  ],
  passes: ['await writeDatabaseDocument(mountPointId, PROJECT_DESCRIPTION_MD_PATH, text)'],
})

defineFence({
  name: 'the whole-character projection',
  door: "the repository's binding (lib/characters/vault/binding.ts), never with a raw row",
  roots: [...SOURCE, 'migrations/scripts'],
  sees: ['lib/characters/vault/write.ts', 'server/main.ts', 'web/src/app/app.ts'],
  find: /\bwriteCharacterVaultManagedFields\(/,
  allowed: {
    'lib/characters/vault/write.ts': { reason: 'the function itself, declared once', matches: 1 },
    'lib/characters/vault/binding.ts': { reason: 'the repository binding: create, and the restore fallback', matches: 1 },
    'migrations/scripts/cutover-characters-to-vault.ts': { reason: 'the frozen 4.6 cutover', matches: 1 },
  },
  catches: ['await writeCharacterVaultManagedFields(mountPointId, { character })'],
  passes: ["import { writeCharacterVaultManagedFields } from '@/lib/characters/vault/write'"],
})

defineFence({
  name: 'the managed fields listed by hand',
  door: 'the layout (lib/characters/vault/layout.ts)',
  roots: SOURCE,
  exclude: [VAULT_DIR],
  sees: SEES,
  find: managedFieldLists,
  catches: ["const MANAGED = ['identity', 'description', 'title', 'aliases', \"pronouns\", 'scenarios']"],
  passes: [
    "const TEXTS = ['identity', 'description', 'manifesto', 'personality', 'title']",
    "const SOME = ['identity', 'description', 'title', 'aliases', 'pronouns']",
  ],
})
