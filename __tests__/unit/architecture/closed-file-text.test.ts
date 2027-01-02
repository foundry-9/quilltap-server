/**
 * A line written after a character was given text of a file closed to embedding is
 * marked, and a marked line is left out of embedded chat text and out of memory. Four
 * things hold that up, and each is fenced here:
 *
 * 1. whoever gives a character the text of a store's file names the file to
 *    `noteFileText` (`lib/mount-index/closed-file-text.ts`), every built-in tool included;
 * 2. whoever reads a chat's lines for an embedding, a memory or a model that sums them up
 *    leaves the marked ones out (`isLeftOutOfRoomText`, `drewOnClosedFile`);
 * 3. whoever has the Librarian post what a tool changed in a file names the file in the same function
 *    (the note of a save in Document Mode has a required field for it);
 * 4. whoever runs tools or builds a prompt for lines of a chat does it inside
 *    `whileWritingLines` (`lib/process/closed-file-text.ts`).
 *
 * A search by meaning is not here: closed files never reach its answer, which
 * `document-vector-readers.test.ts` holds.
 */

import fs from 'node:fs'
import path from 'node:path'

import { defineFence, enclosingFunction, hitAt, outermostFunction, type FenceFile, type Hit } from '../../helpers/fence'
import { listSourceFiles, REPO_ROOT, stripComments } from '../../helpers/source-tree'
import { BUILT_IN_TOOL_EFFECTS } from '@/lib/tools/effects'

/** The matches of `reads` in functions that do not also hold `asks`. */
function withoutAsking(reads: RegExp, asks: RegExp): (file: FenceFile) => Hit[] {
  return (file) =>
    [...file.code.matchAll(reads)]
      .filter((match) => !/\bfunction\s+$/.test(file.code.slice(0, match.index)))
      .filter((match) => !asks.test(outermostFunction(file, match.index)))
      .map((match) => ({ ...hitAt(file, match.index, match[0].length), within: enclosingFunction(file, match.index) }))
}

// ─── 1. The text of a store's file ───────────────────────────────────────────

const NOTES = /\bnote(?:TextShown|FileText|TextOfUnknownFiles|AtlasText)\s*\(/

defineFence({
  name: 'text of a store file handed on without naming the file',
  door: '`noteFileText` (lib/mount-index/closed-file-text.ts), in the function that reads the text',
  roots: ['lib/tools', 'lib/research', 'lib/atlas', 'lib/chat', 'lib/services/chat-message', 'lib/services/commonplace-notifications'],
  sees: ['lib/tools/handlers/doc-edit/text-handlers.ts', 'lib/research/documents.ts', 'lib/atlas/prompt-section.ts'],
  find: withoutAsking(
    /\b(?:readDocument|readDocumentForEdit|readDatabaseDocument|readLetter|listDatabaseBlobTexts|parseKeptImageFrontmatter|scanForResearch)\s*\(|\bdocMountDocuments\s*\.\s*find\w*\s*\(|\bdocMountBlobs\s*\.\s*(?:find|read)\w*\s*\(/g,
    NOTES,
  ),
  allowed: {
    'lib/atlas/vault-readers.ts#scanAtlasFolder': { matches: 1, reason: 'reads the entries, which prompt-section.ts and lookup_atlas name when they tell one' },
    'lib/chat/context/knowledge-injector.ts#retrieveKnowledgeForTurn': { matches: 1, reason: 'the file of a passage found by meaning, which no closed file is' },
    'lib/chat/transcript-projection.ts#projectChatTranscript': { matches: 1, reason: 'the attachments of a line for the page, not for a model' },
    'lib/research/documents.ts#readFromDisk': { matches: 1, reason: 'read for findDocuments, which names the files it quotes' },
    'lib/research/documents.ts#listDocuments': { matches: 2, reason: 'names and dates only, asked without the text' },
    'lib/research/outline.ts#storeOutline': { matches: 1, reason: 'names and dates only, asked without the text' },
    'lib/research/pictures.ts#pictureInFull': { matches: 1, reason: 'one record of lookup_pictures, which names the files of its page' },
    'lib/tools/almanack/phase4-content-problems.ts': { matches: 2, reason: 'a report for the operator, which no model reads' },
    'lib/tools/handlers/doc-edit/blob-handlers.ts#blobPathOccupant': { matches: 3, reason: 'asks what stands at a path and gives no text' },
    'lib/tools/handlers/doc-edit/document-ui-handlers.ts#handleOpenDocument': { matches: 1, reason: 'opens Document Mode and answers with the time of the file' },
    'lib/tools/handlers/doc-edit/file-management-handlers.ts#handleCopyFile': { matches: 1, reason: 'copies the text and answers with the two paths' },
    'lib/tools/handlers/doc-edit/photo-handlers.ts#buildListedImage': { matches: 1, reason: 'one entry of list_images, which names the files of its page' },
    'lib/tools/handlers/doc-edit/text-handlers.ts#ownTextOfUpload': { matches: 1, reason: 'read for doc_grep, which names the files it quotes' },
    'lib/tools/operator-form/resolve.ts#imageChoices': { matches: 1, reason: 'choices in the form of the operator, which no model reads' },
  },
  catches: [
    `export async function executeDocTail(input: Input) { return (await readDocument(input.path)).content.slice(-200) }`,
    `export async function ledgerExcerpt(store: string) { return (await getRepositories().docMountDocuments.findByMountPointId(store))[0].content }`,
  ],
  passes: [
    `export async function executeDocTail(input: Input) { const read = await readDocument(input.path); await noteFileText([input.path], 'doc_tail'); return read.content.slice(-200) }`,
  ],
})

/** What a built-in tool gives instead of the text of a store's file. */
const NO_FILE_TEXT = {
  'a search by meaning, whose answer closed files never reach': ['search'],
  'names, folders and sizes, and what the call itself says': [
    'doc_copy_file', 'doc_create_folder', 'doc_delete_blob', 'doc_delete_file', 'doc_delete_folder', 'doc_focus',
    'doc_list_files', 'doc_move_file', 'doc_move_folder', 'doc_open_document', 'doc_write_blob', 'keep_image',
    'list_documents', 'list_mail', 'send_mail',
  ],
  'a record of its own (a character, a project, an item, a log entry), not a document': [
    'edit_custom_tool', 'inventory_archive', 'inventory_create', 'inventory_equip', 'inventory_give', 'inventory_list',
    'inventory_read', 'inventory_unequip', 'inventory_update', 'log_create_entry', 'log_grep', 'log_read',
    'lookup_character', 'lookup_chat_state', 'lookup_group', 'lookup_project', 'lookup_wardrobe', 'project_info',
    'self_inventory', 'state', 'wardrobe_archive', 'wardrobe_create', 'wardrobe_history', 'wardrobe_list',
    'wardrobe_read', 'wardrobe_rollback', 'wardrobe_take_off', 'wardrobe_update', 'wardrobe_wear',
  ],
  'lines of a chat, or memories made of them': [
    'edit_memory', 'lookup_conversations', 'lookup_memories', 'lookup_messages', 'read_conversation', 'read_memory',
    'read_messages', 'request_full_context', 'submit_final_response', 'upsert_annotation', 'whisper',
  ],
  'an answer from a run whose own tools are in this list': ['ask_carina', 'run_custom'],
  'nothing that is kept in a document store': [
    'generate_image', 'help_navigate', 'help_search', 'help_settings', 'rng', 'search_web', 'terminal_list',
    'terminal_read', 'theme_check_contrast', 'theme_lookup_hooks', 'theme_lookup_tokens', 'theme_propose', 'theme_read_draft',
  ],
}

describe('built-in tools and the text of closed files', () => {
  const sources = listSourceFiles({ roots: ['lib/tools', 'lib/research'] })
    .map((rel) => stripComments(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')))
    .join('\n')
  const notes = (tool: string): boolean =>
    new RegExp(`${NOTES.source}(?:(?!${NOTES.source})[\\s\\S]){0,300}?'${tool}'`).test(sources)
  const told = new Set<string>(Object.values(NO_FILE_TEXT).flat())

  it('each either names the files whose text it gives, or is listed as giving none', () => {
    expect(Object.keys(BUILT_IN_TOOL_EFFECTS).filter((tool) => !notes(tool) && !told.has(tool))).toEqual([])
  })

  it('the list holds only built-in tools that name no file', () => {
    expect([...told].filter((tool) => !(tool in BUILT_IN_TOOL_EFFECTS) || notes(tool))).toEqual([])
  })
})

// ─── 2. Who reads the lines ──────────────────────────────────────────────────

const LEAVES_OUT = /\b(?:isLeftOutOfRoomText|drewOnClosedFile|extractRoomConversation|withoutLinesLeftOut|stretchHeardBy(?:Room)?|isFoldEligibleMessage|isReadByExtraction)\s*\(/

defineFence({
  name: 'lines of a chat read for an embedding, a memory or a summary without leaving out the marked ones',
  door: '`isLeftOutOfRoomText` (lib/schemas/chat.types.ts) for what the whole room knows, `drewOnClosedFile` beside the question who heard a line',
  roots: ['lib/memory', 'lib/scriptorium', 'lib/history', 'lib/scene-close', 'lib/embedding', 'lib/background-jobs/handlers', 'lib/chat', 'lib/services/scene-picture', 'lib/tools/handlers'],
  sees: ['lib/scriptorium/chunk-embedding-text.ts', 'lib/memory/extraction/window.ts', 'lib/history/sweep.ts', 'lib/background-jobs/handlers/conversation-render.ts'],
  find: withoutAsking(/\b(?:getMessages|loadChatMessageEvents|readEveryEvent|hasWhisperTargets)\s*\(/g, LEAVES_OUT),
  allowed: {
    'lib/background-jobs/handlers/autonomous-room-turn.ts#handleAutonomousRoomTurn': { matches: 1, reason: 'the order of turns in a room' },
    'lib/background-jobs/handlers/chat-danger-classification.ts#handleChatDangerClassification': { matches: 1, reason: 'a label for the chat, and no text that is kept' },
    'lib/background-jobs/handlers/memory-regenerate-chat.ts#handleMemoryRegenerateChat': { matches: 1, reason: 'finds the turns to read again, and the extraction of each asks' },
    'lib/chat/apply-chat-continuation.ts#applyChatContinuation': { matches: 1, reason: 'copies the lines into a new chat, each with its mark' },
    'lib/chat/context-summary.ts#sweepSummaryWhispers': { matches: 1, reason: 'finds the old Staff lines of the summary' },
    'lib/chat/context-summary.ts#rewriteUnderLock': { matches: 1, reason: 'who may have the summary, whose text the operator wrote' },
    'lib/chat/context-summary.ts#remirrorContextSummaryOnHost': { matches: 1, reason: 'who may have the summary, which was made without marked lines' },
    'lib/chat/context/turn-transcript.ts#createTurnTranscript': { matches: 1, reason: 'the history of the prompt, where a marked line stays' },
    'lib/chat/opening/run.ts#hasOpener': { matches: 1, reason: 'whether a chat has its first line' },
    'lib/chat/opening/staff.ts#staffRows': { matches: 1, reason: 'the Staff lines a new chat opens with' },
    'lib/chat/summary-vault-copies.ts#withdrawUnreadableSummaryCopies': { matches: 1, reason: 'who may have a copy of the summary' },
    'lib/chat/summary-vault-copies.ts#isSummaryWithheldFrom': { matches: 1, reason: 'who may have a copy of the summary' },
    'lib/chat/transcript-projection.ts#projectChatTranscript': { matches: 1, reason: 'the lines for the page, where a marked line stays' },
    'lib/chat/turn-manager/skip-signal.ts': { matches: 2, reason: 'the order of turns, not what was said' },
    'lib/chat/turn-manager/state.ts': { matches: 3, reason: 'the order of turns, not what was said' },
    'lib/chat/whisper-sweep.ts#sweepPriorWhispers': { matches: 1, reason: 'finds the old Staff lines of a kind' },
    'lib/memory/extraction/catchup.ts#findFoldCatchupCandidates': { matches: 1, reason: 'counts the lines left to read, and the fold asks when it reads them' },
    'lib/memory/extraction/context.ts#messages': { matches: 1, reason: 'the lines of a pass, which its window takes in through the rule' },
    'lib/memory/extraction/cursors.ts#advanceUnderLock': { matches: 1, reason: 'the order of the lines only' },
    'lib/memory/extraction/window.ts#heardByEachMessage': { matches: 1, reason: 'who was there to hear a line, not what is made of it' },
    'lib/scene-close/resolve.ts#resolveSceneStretch': { matches: 1, reason: 'the bounds of a closed scene' },
    'lib/scene-close/stretch.ts#loadChatLedgerView': { matches: 1, reason: 'the lines of a scene, which the service takes through isFoldEligibleMessage' },
    'lib/scriptorium/conversation-search.ts#takeView': { matches: 2, reason: 'a search by words, which still finds a marked line' },
    'lib/scriptorium/render-chat.ts#renderChatConversation': { matches: 1, reason: 'the stored text of the chat, and the text to embed is made by chunk-embedding-text.ts' },
    'lib/tools/handlers/brahma-lookup-handler.ts#readMessages': { matches: 1, reason: 'the lines as they stand, for a reader in a later turn' },
    'lib/tools/handlers/read-conversation-handler.ts#executeReadConversationTool': { matches: 1, reason: 'the lines as they stand, for a reader in a later turn' },
  },
  catches: [
    `export async function digest(chatId: string) { return embed((await repos.chats.getMessages(chatId)).map((m) => m.content).join()) }`,
    `export async function digest(chatId: string) { return embed((await loadChatMessageEvents(chatId)).filter((m) => !hasWhisperTargets(m))) }`,
  ],
  passes: [
    `export async function digest(chatId: string) { return embed((await loadChatMessageEvents(chatId)).filter((m) => !isLeftOutOfRoomText(m))) }`,
  ],
})

// ─── 3. The notes that quote a file ──────────────────────────────────────────

defineFence({
  name: 'the Librarian\'s note of a change posted without naming the file',
  door: '`noteTextShown` (lib/tools/handlers/doc-edit/shared.ts), before the note is posted',
  roots: ['lib', 'server'],
  sees: ['lib/tools/handlers/doc-edit/text-handlers.ts', 'lib/tools/handlers/doc-edit/markdown-handlers.ts'],
  find: withoutAsking(/\bpostLibrarianWriteAnnouncement\s*\(/g, NOTES),
  allowed: {},
  catches: [`export async function handleAppend(input: Input) { await writeDocument(at, text); await postLibrarianWriteAnnouncement({ chatId, change }) }`],
  passes: [`export async function handleAppend(input: Input) { await noteTextShown(at, 'doc_append', text); await postLibrarianWriteAnnouncement({ chatId, change }) }`],
})

// ─── 4. Who writes them ──────────────────────────────────────────────────────

defineFence({
  name: 'tools run, or a prompt built, outside the scope that marks the lines',
  door: '`whileWritingLines` (lib/process/closed-file-text.ts) around the work that writes the lines',
  roots: ['lib', 'server'],
  sees: ['lib/services/chat-message/orchestrator.service.ts', 'lib/services/console-engine/engine.ts', 'lib/pascal/run-service.ts'],
  find: withoutAsking(
    /\b(?:processToolCalls|executeToolCallWithContext|runToolLoopCore|runOneShotToolLoop|buildMessageContext|runCustomTool|runCarinaQuery|executeCustomTool|poseLlmConsult)\s*\(/g,
    /\b(?:whileWritingLines|forTheRunsLines)\s*\(/,
  ),
  allowed: {
    'lib/pascal/intervention/recompute.ts#recomputeRun': { matches: 1, reason: 'deals again from the answers at hand and asks no model' },
    'lib/pascal/run-service.ts#runCustomTool': { matches: 1, reason: 'inside the run that asked for it, whose scope this is' },
    'lib/pascal/llm-research.ts#researchConsult': { matches: 1, reason: 'inside the run that asked for it, whose scope this is' },
    'lib/pascal/trigger-runner.ts#runTriggered': { matches: 1, reason: 'a phrase in a line of a turn, inside the scope of the turn' },
    'lib/services/agent-loop/one-shot-loop.ts#runOneShotToolLoop': { matches: 1, reason: 'inside the run that asked for it, whose scope this is' },
    'lib/services/agent-loop/tool-loop-core.ts#runToolLoopCore': { matches: 2, reason: 'inside the run that asked for it, whose scope this is' },
    'lib/services/atlas-lore/atlas-lore.service.ts#runAtlasLoreDraft': { matches: 1, reason: 'a draft for the operator, which writes no line' },
    'lib/services/scenario-builder/scenario-builder.service.ts#runScenarioBuilder': { matches: 1, reason: 'a draft for the operator, which writes no line' },
    'lib/services/wardrobe-design/wardrobe-design.service.ts#runWardrobeInstructionDesign': { matches: 1, reason: 'a draft for the operator, which writes no line' },
    'lib/services/brahma-console/one-shot.service.ts#runBrahmaQuery': { matches: 1, reason: 'an answer of Carina, inside the turn that asked' },
    'lib/services/carina/carina.service.ts#runCarinaQuery': { matches: 1, reason: 'inside the turn that asked, whose lines the answer may reach' },
    'lib/services/carina/markup-runner.ts#runCarinaMarkupQuery': { matches: 1, reason: 'inside the turn that asked, whose lines the answer may reach' },
    'lib/services/chat-message/native-tool-loop.service.ts#runNativeToolLoop': { matches: 2, reason: 'inside processMessage, which opens the scope' },
    'lib/services/chat-message/text-tool-loop.service.ts#runTextToolPass': { matches: 1, reason: 'inside processMessage, which opens the scope' },
    'lib/services/chat-message/tool-execution.service.ts#runCall': { matches: 1, reason: 'inside the run that asked for it, whose scope this is' },
    'lib/services/chat-message/orchestrator.service.ts#messageContextFor': { matches: 1, reason: 'inside processMessage, which opens the scope' },
    'lib/services/chat-message/regenerate-swipe.service.ts#regenerateLine': { matches: 1, reason: 'inside regenerateMessageAsSwipe, which opens the scope' },
    'lib/services/console-engine/engine.ts#processConsoleResponse': { matches: 1, reason: 'inside the run of the engine, which opens the scope' },
    'lib/services/help-chat/orchestrator.service.ts#runTools': { matches: 1, reason: 'inside the run of the help chat, which opens the scope' },
    'lib/tools/handlers/ask-carina-handler.ts#executeAskCarinaTool': { matches: 1, reason: 'inside the run that asked for it, whose scope this is' },
    'lib/tools/handlers/run-custom-handler.ts#executeRunCustomTool': { matches: 1, reason: 'inside the run that asked for it, whose scope this is' },
    'server/routes/v1/chats/[id]/actions/run-tool.ts#runTool': { matches: 1, reason: 'inside handleRunTool, which opens the scope' },
    'server/routes/v1/custom-tools/route.ts#handlePreview': { matches: 1, reason: 'a trial in the Workbench, which writes no line' },
  },
  catches: [`export async function answerLater(chatId: string) { await processToolCalls(chatId); await repos.chats.addMessage(chatId, line) }`],
  passes: [`export async function answerLater(chatId: string) { await whileWritingLines(async () => { await processToolCalls(chatId) }) }`],
})
