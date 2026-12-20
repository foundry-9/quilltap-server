/**
 * Tool definition parameters — snapshot test
 *
 * Captures the OpenAI-shape `parameters` JSON Schema derived from each tool's
 * Zod input schema. Any drift between the Zod source of truth and the JSON
 * output (intended or accidental) will fail this snapshot and force a
 * deliberate review of what changed before it ships to providers.
 *
 * If a snapshot diff is intentional (e.g., a new tool parameter, a tightened
 * constraint), update with `npx jest -u lib/tools/__tests__/tool-definitions-snapshot.test.ts`
 * and review the diff in the PR.
 */

import { askCarinaToolDefinition } from '../ask-carina-tool'
import { showImageToolDefinition } from '../show-image-tool'
import { describeImageToolDefinition } from '../describe-image-tool'
import { docCopyFileToolDefinition } from '../doc-copy-file-tool'
import { docCreateFolderToolDefinition } from '../doc-create-folder-tool'
import { docDeleteBlobToolDefinition } from '../doc-delete-blob-tool'
import { docDeleteFileToolDefinition } from '../doc-delete-file-tool'
import { docDeleteFolderToolDefinition } from '../doc-delete-folder-tool'
import { docFocusToolDefinition } from '../doc-focus-tool'
import { docGrepToolDefinition } from '../doc-grep-tool'
import { docInsertTextToolDefinition } from '../doc-insert-text-tool'
import { docListBlobsToolDefinition } from '../doc-list-blobs-tool'
import { docListFilesToolDefinition } from '../doc-list-files-tool'
import { docMoveFileToolDefinition } from '../doc-move-file-tool'
import { docMoveFolderToolDefinition } from '../doc-move-folder-tool'
import { docOpenDocumentToolDefinition } from '../doc-open-document-tool'
import { docReadBlobToolDefinition } from '../doc-read-blob-tool'
import { docReadFileToolDefinition } from '../doc-read-file-tool'
import { docReadFrontmatterToolDefinition } from '../doc-read-frontmatter-tool'
import { docReadHeadingToolDefinition } from '../doc-read-heading-tool'
import { docStrReplaceToolDefinition } from '../doc-str-replace-tool'
import { docUpdateFrontmatterToolDefinition } from '../doc-update-frontmatter-tool'
import { docUpdateHeadingToolDefinition } from '../doc-update-heading-tool'
import { docWriteBlobToolDefinition } from '../doc-write-blob-tool'
import { docWriteFileToolDefinition } from '../doc-write-file-tool'
import { helpNavigateToolDefinition } from '../help-navigate-tool'
import { helpSearchToolDefinition } from '../help-search-tool'
import { helpSettingsToolDefinition } from '../help-settings-tool'
import { imageGenerationToolDefinition } from '../image-generation-tool'
import { keepImageToolDefinition } from '../keep-image-tool'
import { listMailToolDefinition } from '../list-mail-tool'
import { readMailToolDefinition } from '../read-mail-tool'
import { listImagesToolDefinition } from '../list-images-tool'
import { sendMailToolDefinition } from '../send-mail-tool'
import { projectInfoToolDefinition } from '../project-info-tool'
import { readConversationToolDefinition } from '../read-conversation-tool'
import { logCreateEntryToolDefinition } from '../log-create-entry-tool'
import { logGrepToolDefinition } from '../log-grep-tool'
import { logReadToolDefinition } from '../log-read-tool'
import { requestFullContextToolDefinition } from '../request-full-context-tool'
import { rngToolDefinition } from '../rng-tool'
import { runCustomToolDefinition } from '../run-custom-tool'
import { editCustomToolToolDefinition } from '../edit-custom-tool-tool'
import { runSqlToolDefinition } from '../run-sql-tool'
import { lookupCharacterToolDefinition } from '../lookup-character-tool'
import { findDocumentsToolDefinition } from '../find-documents-tool'
import { listDocumentsToolDefinition } from '../list-documents-tool'
import { lookupConversationsToolDefinition } from '../lookup-conversations-tool'
import { lookupGroupToolDefinition, lookupProjectToolDefinition } from '../lookup-group-tool'
import { lookupAtlasToolDefinition, lookupWardrobeToolDefinition } from '../lookup-wardrobe-tool'
import { lookupChatStateToolDefinition } from '../lookup-chat-state-tool'
import { lookupPicturesToolDefinition } from '../lookup-pictures-tool'
import { lookupMemoriesToolDefinition } from '../lookup-memories-tool'
import { lookupMessagesToolDefinition } from '../lookup-messages-tool'
import { readMessagesToolDefinition } from '../read-messages-tool'
import { themeReadDraftToolDefinition } from '../theme-read-draft-tool'
import { themeLookupTokensToolDefinition } from '../theme-lookup-tokens-tool'
import { themeLookupHooksToolDefinition } from '../theme-lookup-hooks-tool'
import { themeCheckContrastToolDefinition } from '../theme-check-contrast-tool'
import { themeProposeToolDefinition } from '../theme-propose-tool'
import {
  searchScriptoriumToolDefinition,
  searchScriptoriumBrahmaToolDefinition,
  searchScriptoriumScenarioToolDefinition,
} from '../search-scriptorium-tool'
import { selfInventoryToolDefinition } from '../self-inventory-tool'
import { stateToolDefinition } from '../state-tool'
import { submitFinalResponseToolDefinition } from '../submit-final-response-tool'
import { terminalListToolDefinition } from '../terminal-list-tool'
import { terminalReadToolDefinition } from '../terminal-read-tool'
import { upsertAnnotationToolDefinition } from '../upsert-annotation-tool'
import { wardrobeListToolDefinition } from '../wardrobe-list-tool'
import { wardrobeReadToolDefinition } from '../wardrobe-read-tool'
import { wardrobeCreateToolDefinition } from '../wardrobe-create-tool'
import { wardrobeUpdateToolDefinition } from '../wardrobe-update-tool'
import { wardrobeArchiveToolDefinition } from '../wardrobe-archive-tool'
import { wardrobeWearToolDefinition } from '../wardrobe-wear-tool'
import { wardrobeTakeOffToolDefinition } from '../wardrobe-take-off-tool'
import { wardrobeRollbackToolDefinition } from '../wardrobe-rollback-tool'
import { wardrobeHistoryToolDefinition } from '../wardrobe-history-tool'
import { inventoryListToolDefinition } from '../inventory-list-tool'
import { inventoryReadToolDefinition } from '../inventory-read-tool'
import { readMemoryToolDefinition } from '../read-memory-tool'
import { editMemoryToolDefinition } from '../edit-memory-tool'
import { inventoryEquipToolDefinition } from '../inventory-equip-tool'
import { inventoryUnequipToolDefinition } from '../inventory-unequip-tool'
import { inventoryCreateToolDefinition } from '../inventory-create-tool'
import { inventoryUpdateToolDefinition } from '../inventory-update-tool'
import { inventoryArchiveToolDefinition } from '../inventory-archive-tool'
import { inventoryGiveToolDefinition } from '../inventory-give-tool'
import { webSearchToolDefinition } from '../web-search-tool'
import { whisperToolDefinition } from '../whisper-tool'
import { BUILT_IN_TOOL_EFFECTS, effectOfToolCall, isComputedToolEffect, TOOL_EFFECTS } from '../effects'
import { BUILT_IN_TOOL_PICKER } from '../tool-picker'
import { countToolSchemaTokens } from '@/lib/tokens/token-counter'
import { fitToolsToBudget } from '../tool-budget'
import { getRecommendedContextAllocation } from '@/lib/llm/model-context-data'

const ALL_TOOLS = {
  askCarina: askCarinaToolDefinition,
  showImage: showImageToolDefinition,
  describeImage: describeImageToolDefinition,
  docCopyFile: docCopyFileToolDefinition,
  docCreateFolder: docCreateFolderToolDefinition,
  docDeleteBlob: docDeleteBlobToolDefinition,
  docDeleteFile: docDeleteFileToolDefinition,
  docDeleteFolder: docDeleteFolderToolDefinition,
  docFocus: docFocusToolDefinition,
  docGrep: docGrepToolDefinition,
  docInsertText: docInsertTextToolDefinition,
  docListBlobs: docListBlobsToolDefinition,
  docListFiles: docListFilesToolDefinition,
  docMoveFile: docMoveFileToolDefinition,
  docMoveFolder: docMoveFolderToolDefinition,
  docOpenDocument: docOpenDocumentToolDefinition,
  docReadBlob: docReadBlobToolDefinition,
  docReadFile: docReadFileToolDefinition,
  docReadFrontmatter: docReadFrontmatterToolDefinition,
  docReadHeading: docReadHeadingToolDefinition,
  docStrReplace: docStrReplaceToolDefinition,
  docUpdateFrontmatter: docUpdateFrontmatterToolDefinition,
  docUpdateHeading: docUpdateHeadingToolDefinition,
  docWriteBlob: docWriteBlobToolDefinition,
  docWriteFile: docWriteFileToolDefinition,
  helpNavigate: helpNavigateToolDefinition,
  helpSearch: helpSearchToolDefinition,
  helpSettings: helpSettingsToolDefinition,
  imageGeneration: imageGenerationToolDefinition,
  inventoryList: inventoryListToolDefinition,
  inventoryRead: inventoryReadToolDefinition,
  readMemory: readMemoryToolDefinition,
  editMemory: editMemoryToolDefinition,
  inventoryEquip: inventoryEquipToolDefinition,
  inventoryUnequip: inventoryUnequipToolDefinition,
  inventoryCreate: inventoryCreateToolDefinition,
  inventoryUpdate: inventoryUpdateToolDefinition,
  inventoryArchive: inventoryArchiveToolDefinition,
  inventoryGive: inventoryGiveToolDefinition,
  keepImage: keepImageToolDefinition,
  listMail: listMailToolDefinition,
  readMail: readMailToolDefinition,
  listImages: listImagesToolDefinition,
  sendMail: sendMailToolDefinition,
  projectInfo: projectInfoToolDefinition,
  readConversation: readConversationToolDefinition,
  logCreateEntry: logCreateEntryToolDefinition,
  logGrep: logGrepToolDefinition,
  logRead: logReadToolDefinition,
  requestFullContext: requestFullContextToolDefinition,
  rng: rngToolDefinition,
  runCustom: runCustomToolDefinition,
  editCustomTool: editCustomToolToolDefinition,
  runSql: runSqlToolDefinition,
  lookupCharacter: lookupCharacterToolDefinition,
  lookupMemories: lookupMemoriesToolDefinition,
  lookupMessages: lookupMessagesToolDefinition,
  readMessages: readMessagesToolDefinition,
  findDocuments: findDocumentsToolDefinition,
  listDocuments: listDocumentsToolDefinition,
  lookupConversations: lookupConversationsToolDefinition,
  lookupGroup: lookupGroupToolDefinition,
  lookupProject: lookupProjectToolDefinition,
  lookupWardrobe: lookupWardrobeToolDefinition,
  lookupAtlas: lookupAtlasToolDefinition,
  lookupChatState: lookupChatStateToolDefinition,
  lookupPictures: lookupPicturesToolDefinition,
  themeReadDraft: themeReadDraftToolDefinition,
  themeLookupTokens: themeLookupTokensToolDefinition,
  themeLookupHooks: themeLookupHooksToolDefinition,
  themeCheckContrast: themeCheckContrastToolDefinition,
  themePropose: themeProposeToolDefinition,
  searchScriptorium: searchScriptoriumToolDefinition,
  searchScriptoriumBrahma: searchScriptoriumBrahmaToolDefinition,
  searchScriptoriumScenario: searchScriptoriumScenarioToolDefinition,
  selfInventory: selfInventoryToolDefinition,
  state: stateToolDefinition,
  submitFinalResponse: submitFinalResponseToolDefinition,
  terminalList: terminalListToolDefinition,
  terminalRead: terminalReadToolDefinition,
  upsertAnnotation: upsertAnnotationToolDefinition,
  wardrobeList: wardrobeListToolDefinition,
  wardrobeRead: wardrobeReadToolDefinition,
  wardrobeCreate: wardrobeCreateToolDefinition,
  wardrobeUpdate: wardrobeUpdateToolDefinition,
  wardrobeArchive: wardrobeArchiveToolDefinition,
  wardrobeWear: wardrobeWearToolDefinition,
  wardrobeTakeOff: wardrobeTakeOffToolDefinition,
  wardrobeRollback: wardrobeRollbackToolDefinition,
  wardrobeHistory: wardrobeHistoryToolDefinition,
  webSearch: webSearchToolDefinition,
  whisper: whisperToolDefinition,
}

describe('tool definitions: derived OpenAI parameters', () => {
  for (const [key, tool] of Object.entries(ALL_TOOLS)) {
    it(`${key}: parameters snapshot`, () => {
      expect(tool.function.parameters).toMatchSnapshot()
    })
  }

  it('every tool exposes name + description + parameters', () => {
    for (const [key, tool] of Object.entries(ALL_TOOLS)) {
      expect(tool.function.name).toBeTruthy()
      expect(tool.function.description).toBeTruthy()
      expect(tool.function.parameters).toBeTruthy()
      expect((tool.function.parameters as Record<string, unknown>).type).toBe('object')
    }
    expect.assertions(Object.entries(ALL_TOOLS).length * 4)
  })
})

describe('tool definitions: the tool picker', () => {
  // Every built-in tool is either listed in the per-chat tool picker or left
  // out with a reason — the route's hand list drifted behind the tool set.
  it('every declared tool has a picker entry', () => {
    expect(Object.keys(BUILT_IN_TOOL_EFFECTS).filter((name) => !(name in BUILT_IN_TOOL_PICKER))).toEqual([])
  })

  it('every picker entry names a declared tool', () => {
    expect(Object.keys(BUILT_IN_TOOL_PICKER).filter((name) => !(name in BUILT_IN_TOOL_EFFECTS))).toEqual([])
  })

  it('a listed entry carries its own definition, and an unlisted one a reason', () => {
    for (const [name, entry] of Object.entries(BUILT_IN_TOOL_PICKER)) {
      if (entry.listed) {
        expect({ name, defines: entry.definition.function.name }).toEqual({ name, defines: name })
        expect(entry.name.length).toBeGreaterThan(0)
        expect(entry.description.length).toBeGreaterThan(0)
      } else {
        expect({ name, hasReason: entry.reason.length > 0 }).toEqual({ name, hasReason: true })
      }
    }
  })

  it('picker snapshot (listed category, or "unlisted")', () => {
    expect(
      Object.fromEntries(
        Object.entries(BUILT_IN_TOOL_PICKER).map(([name, e]) => [name, e.listed ? `${e.category}${e.requires ? ` [${e.requires.join(', ')}]` : ''}` : 'unlisted']),
      ),
    ).toMatchSnapshot()
  })
})

describe('tool definitions: declared effects', () => {
  it('every registered tool declares an effect', () => {
    const missing = Object.values(ALL_TOOLS)
      .map((tool) => tool.function.name)
      .filter((name) => !(name in BUILT_IN_TOOL_EFFECTS))
    expect(missing).toEqual([])
  })

  it('every declared effect names a registered tool', () => {
    const registered = new Set(Object.values(ALL_TOOLS).map((tool) => tool.function.name))
    expect(Object.keys(BUILT_IN_TOOL_EFFECTS).filter((name) => !registered.has(name))).toEqual([])
  })

  it('effects snapshot (static effect, or "computed (max <effect>)")', () => {
    const table = Object.fromEntries(
      Object.entries(BUILT_IN_TOOL_EFFECTS)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, spec]) => [name, isComputedToolEffect(spec) ? `computed (max ${spec.maxEffect})` : spec])
    )
    expect(table).toMatchSnapshot()
  })

  it('every static effect is a known level', () => {
    for (const spec of Object.values(BUILT_IN_TOOL_EFFECTS)) {
      if (!isComputedToolEffect(spec)) expect(TOOL_EFFECTS).toContain(spec)
    }
  })

  // A computed effect must cover every branch its schema allows, and never
  // exceed the maximum it declares.
  const COMPUTED_EXAMPLES: Record<string, Array<[unknown, string]>> = {
    state: [
      [{ operation: 'fetch' }, 'read'],
      [{ operation: 'fetch', context: 'project', path: 'a.b' }, 'read'],
      [{ operation: 'set', path: 'a', value: 1 }, 'write'],
      [{ operation: 'delete', path: 'a' }, 'destroy'],
      [{ operation: 'explode' }, 'write'],
    ],
    edit_custom_tool: [
      [{ action: 'schema' }, 'none'],
      [{ mount_point: 'self', file: 'unlock' }, 'read'],
      [{ mount_point: 'self', file: 'unlock', content: '{}' }, 'write'],
      [{}, 'write'],
    ],
    doc_open_document: [
      [{ path: 'Notes/today.md' }, 'read'],
      [{ uri: 'qtap://Some Store/a.md' }, 'read'],
      [{ path: 'Notes/new.md', create: true }, 'write'],
      [{ title: 'Blank' }, 'write'],
      [{}, 'write'],
    ],
    run_custom: [
      [{ tool: 'peek' }, 'read'],
      [{ tool: 'unlock' }, 'write'],
      [{ tool: 'unknown' }, 'write'],
      [{}, 'write'],
    ],
  }
  const lookups = { customToolEffects: new Map([['peek', 'read' as const], ['unlock', 'write' as const]]) }

  it('every computed tool has examples', () => {
    const computed = Object.entries(BUILT_IN_TOOL_EFFECTS)
      .filter(([, spec]) => isComputedToolEffect(spec))
      .map(([name]) => name)
      .sort()
    expect(computed).toEqual(Object.keys(COMPUTED_EXAMPLES).sort())
  })

  for (const [name, examples] of Object.entries(COMPUTED_EXAMPLES)) {
    it(`${name}: computed effect covers each branch`, () => {
      const spec = BUILT_IN_TOOL_EFFECTS[name]
      for (const [input, expected] of examples) {
        expect(effectOfToolCall(name, input, lookups)).toBe(expected)
      }
      if (isComputedToolEffect(spec)) {
        for (const [input] of examples) {
          const order = ['none', 'read', 'write', 'destroy']
          expect(order.indexOf(spec(input, lookups))).toBeLessThanOrEqual(order.indexOf(spec.maxEffect))
        }
      }
    })
  }
})

describe('tool definitions: schema size', () => {
  // Every schema is sent on every request and counts against the model's
  // window, so a description that grows costs every turn. These are ceilings,
  // not targets: lower one when a schema is trimmed, and raise one only with a
  // reason worth its tokens on an 8K model.
  const DEFAULT_CEILING = 800
  const NAMED_CEILINGS: Record<string, number> = {
    self_inventory: 2050,
    wardrobe_create: 1600,
    theme_propose: 1400,
    generate_image: 1100,
    wardrobe_update: 1100,
  }
  /** All the definitions together (the three `search` variants included). */
  const TOTAL_CEILING = 40_500

  const sizes = Object.entries(ALL_TOOLS).map(([key, tool]) => ({
    key,
    name: tool.function.name,
    tokens: countToolSchemaTokens([tool]),
  }))

  it('no tool costs more than its ceiling', () => {
    const over = sizes
      .filter(({ name, tokens }) => tokens > (NAMED_CEILINGS[name] ?? DEFAULT_CEILING))
      .map(({ key, name, tokens }) => `${key} (${name}): ${tokens} > ${NAMED_CEILINGS[name] ?? DEFAULT_CEILING}`)
    expect(over).toEqual([])
  })

  it('a named ceiling names a declared tool that needs it', () => {
    for (const [name, ceiling] of Object.entries(NAMED_CEILINGS)) {
      const largest = Math.max(0, ...sizes.filter((size) => size.name === name).map((size) => size.tokens))
      expect({ name, needed: largest > DEFAULT_CEILING, ceiling: ceiling > DEFAULT_CEILING }).toEqual({ name, needed: true, ceiling: true })
    }
  })

  it('the definitions together stay under their ceiling', () => {
    expect(countToolSchemaTokens(Object.values(ALL_TOOLS))).toBeLessThanOrEqual(TOTAL_CEILING)
  })

  it('an 8K model holds search, whisper and dice together', () => {
    const budget = getRecommendedContextAllocation('OLLAMA', 'an-unlisted-model', { maxContext: 8192 }).toolSchemas
    const fitted = fitToolsToBudget(
      [searchScriptoriumToolDefinition, whisperToolDefinition, rngToolDefinition, stateToolDefinition, imageGenerationToolDefinition],
      budget,
    )
    const kept = fitted.kept.map((tool) => tool.function.name)
    expect(kept).toEqual(expect.arrayContaining(['search', 'whisper', 'rng']))
  })
})
