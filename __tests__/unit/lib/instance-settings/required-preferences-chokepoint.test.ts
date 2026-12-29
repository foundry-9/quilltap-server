/**
 * A reader that decides something by a preference names it in
 * `getInstanceSettings({ require })` (refactor 5.1, S1.P15; "Preferences" in
 * docs/developer/rules/data-and-jobs.md): otherwise a damaged one is its
 * default there. The first fence looks at every read that requires nothing,
 * whatever preference it is made for, and lists why each may go on with a
 * default. It does not try to tell from the source which preference decides:
 * when it did, it missed the two that name a picture's provider.
 */

import ts from 'typescript'

import { defineFence, hitAt } from '../../../helpers/fence'
import { nodesWhere } from '../../../helpers/repository-calls'

/** The reader's name where it is called with nothing, or handed over (`readOr(null, getInstanceSettings, …)`). */
function requiresNothing(node: ts.Node): boolean {
  if (!ts.isIdentifier(node) || node.text !== 'getInstanceSettings') return false
  if (ts.isImportSpecifier(node.parent) || ts.isTypeQueryNode(node.parent)) return false
  return !(ts.isCallExpression(node.parent) && node.parent.expression === node && node.parent.arguments.length > 0)
}

/** What builds a selection of the background model out of the settings it is given. */
const BUILDS_CHEAP = /\b(?:buildCheapLLMConfig|resolveCheapLLMSelectionForUser|selectCheapLLMFromProfiles|getCheapLLMProvider)\b/

/** A read that requires something, and not the setting that names the background model. */
function requiresAnother(node: ts.Node): boolean {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'getInstanceSettings'
    && node.arguments.length > 0 && !/\b(?:cheapLLMSettings|MODEL_ROUTE_PREFERENCES)\b/.test(node.arguments[0].getText())
}

const TURN = 'a turn, which one damaged preference must not stop'
const SHOWN = 'shows the settings in force, and decides nothing'
const DRAWS_NOTHING = 'by default the feature is off, so a damaged value draws and pays for nothing'

defineFence({
  name: 'the preferences read with none of them required',
  door: "`getInstanceSettings({ require: [...] })`, with `MODEL_ROUTE_PREFERENCES` for what chooses the model of background work",
  roots: ['lib', 'server'],
  exclude: ['lib/instance-settings/'],
  sees: ['lib/memory/settings.ts', 'lib/llm/vision-request.ts', 'lib/image-gen/profile-resolution.ts', 'server/routes/v1/images/route.ts'],
  find: (file) => (/\bgetInstanceSettings\b/.test(file.code) ? nodesWhere(file.ast(), requiresNothing) : [])
    .map((node) => hitAt(file, node.getStart(), node.getWidth())),
  allowed: {
    'lib/services/chat-message/orchestrator.service.ts': { matches: 1, reason: TURN },
    'lib/services/chat-message/regenerate-swipe.service.ts': { matches: 1, reason: `${TURN}; what becomes of the memories is read by itself, and required` },
    'server/routes/v1/chats/[id]/messages/[messageId]/route.ts': { matches: 1, reason: 'a reply pasted in through the Courier, saved whatever is damaged; the summary fold and the jobs that follow it read the settings again' },
    'lib/services/help-chat/orchestrator.service.ts': { matches: 1, reason: 'asks after a turn whether a summary is due; the fold and the title job read the settings again' },
    'lib/services/console-engine/engine.ts': { matches: 1, reason: 'asks after a turn whether a summary is due; the fold and the title job read the settings again' },
    'lib/chat/opening/arrival.ts': { matches: 1, reason: 'the seat is in the chat already; a character without an outfit would be worse than one dressed by the default model' },
    'lib/chat/context-summary.ts': { matches: 1, reason: 'whether a new title asks for a new background; the title is paid for. The fold itself requires both' },
    'lib/chat/file-attachment-fallback.ts': { matches: 1, reason: 'the default names no uncensored vision profile, so nothing is sent to one' },
    'lib/memory/cheap-llm-tasks/fallback.ts': { matches: 1, reason: 'the default allows no stand-in for a route without a profile' },
    'lib/services/llm-logging.service.ts': { matches: 1, reason: 'the default logs, as before anything is saved; what is deleted requires the setting' },
    'lib/llm/local-parallel-calls.ts': { matches: 1, reason: SHOWN },
    'lib/tools/handlers/help-settings-handler.ts': { matches: 7, reason: SHOWN },
    'lib/tools/almanack/phase2-machinery.ts': { matches: 3, reason: SHOWN },
    'lib/tools/almanack/phase3-ledgers.ts': { matches: 1, reason: SHOWN },
    'lib/tools/almanack/phase4-content-problems.ts': { matches: 1, reason: SHOWN },
    'lib/tools/handlers/self-inventory/holdings.ts': { matches: 1, reason: SHOWN },
    'server/routes/v1/chats/[id]/actions/export-markdown.ts': { matches: 1, reason: SHOWN },
    'lib/chat/transcript-projection.ts': { matches: 1, reason: SHOWN },
    'lib/chat/opening/defaults.ts': { matches: 1, reason: 'what a dialog shows before a chat is made; `castChat` requires what the chat may not be made without' },
    'lib/settings/chat-ladder-context.ts': { matches: 2, reason: 'the last rung of a chat\'s own settings; its callers show them, or turn agent mode over' },
    'lib/wardrobe/tool-image-generation.ts': { matches: 1, reason: DRAWS_NOTHING },
    'lib/dynamic-backgrounds/settings.ts': { matches: 1, reason: DRAWS_NOTHING },
    'server/routes/v1/chats/[id]/actions/story-background.ts': { matches: 1, reason: DRAWS_NOTHING },
    'lib/pascal/run-service.ts': { matches: 1, reason: 'whether a run is held for the operator; by default it is, and he can let it stand' },
    'lib/memory/time/calendar-refresh.ts': { matches: 1, reason: 'the calendar that recall counts days on; recall goes on without one' },
    'lib/chat/context/turn-whispers.ts': { matches: 1, reason: TURN },
    'lib/services/chat-message/turn-holds.service.ts': { matches: 1, reason: TURN },
    'lib/import/sillytavern-import-service.ts': { matches: 1, reason: 'the roleplay template an imported chat starts on; none by default, and a person can set one' },
  },
  catches: [
    'const policy = resolveConciergeSettings(await getInstanceSettings(), chat)',
    'const id = (await getInstanceSettings()).imageDescriptionProfileId',
    "const cheap = (await readOr(null, getInstanceSettings, 'goes on with the default'))?.cheapLLMSettings",
  ],
  passes: [
    "const policy = resolveConciergeSettings(await getInstanceSettings({ require: ['conciergeSettings'] }), chat)",
    "import { getInstanceSettings } from '@/lib/instance-settings'; let cheap: Awaited<ReturnType<typeof getInstanceSettings>>['cheapLLMSettings']",
  ],
})

defineFence({
  name: 'the background model chosen from settings that were read for something else',
  door: '`getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES })`: a damaged `cheapLLMSettings` is its default there, and the text goes to a model nobody chose',
  roots: ['lib', 'server'],
  exclude: ['lib/instance-settings/'],
  sees: ['lib/background-jobs/handlers/character-avatar.ts', 'lib/tools/handlers/image-generation-handler.ts', 'server/routes/v1/images/route.ts'],
  find: (file) => (BUILDS_CHEAP.test(file.code) ? nodesWhere(file.ast(), requiresAnother) : [])
    .map((node) => hitAt(file, node.getStart(), node.getWidth())),
  catches: [
    "const s = await getInstanceSettings({ require: ['conciergeSettings'] }); await resolveCheapLLMSelectionForUser(repos, s)",
  ],
  passes: [
    'const s = await getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES }); await resolveCheapLLMSelectionForUser(repos, s)',
    "const s = await getInstanceSettings({ require: ['cheapLLMSettings'] }); buildCheapLLMConfig(s)",
    "const policy = resolveConciergeSettings(await getInstanceSettings({ require: ['conciergeSettings'] }), chat)",
  ],
})

/** What starts work that nobody waits for, or that a job does later. */
const STARTS_WORK = /^(?:trigger[A-Z]\w*|enqueue[A-Z]\w*|runDetached|runStoppable)$/
/** A choice of the background model or of who may be sent a refusal, made by whoever starts it. */
const CHOICE = /^(?:selection|cheapLLM|cheapLLMSelection|cheapLLMSettings|conciergeSettings|conciergePolicy|uncensoredFallback)$/

/** A start of such work that is handed a choice, instead of the work reading the preferences itself. */
function handsOnAChoice(node: ts.Node): boolean {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && STARTS_WORK.test(node.expression.text)
    && node.arguments.some((argument) => nodesWhere(argument, (inner) => ts.isIdentifier(inner) && CHOICE.test(inner.text)).length > 0)
}

const ONLY_ASKED_FOR = 'the trigger looks only whether there are any; the fold and the jobs read the settings themselves'

defineFence({
  name: 'a turn\'s choice of the background model, handed to work that nobody waits for',
  door: 'the work reads `getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES })` itself, as `runContextSummaryFold` and `resolvePassRoute` do: in a turn\'s copy a damaged preference is already its default',
  roots: ['lib', 'server'],
  sees: ['lib/services/chat-message/message-finalizer.service.ts', 'lib/services/chat-message/memory-trigger.service.ts', 'lib/services/chat-message/compression-cache.service.ts'],
  find: (file) => nodesWhere(file.ast(), handsOnAChoice).map((node) => hitAt(file, node.getStart(), node.getWidth())),
  allowed: {
    'lib/services/help-chat/orchestrator.service.ts': { matches: 2, reason: ONLY_ASKED_FOR },
    'lib/services/console-engine/engine.ts': { matches: 1, reason: ONLY_ASKED_FOR },
  },
  catches: [
    'triggerAsyncCompression({ chatId, compressionOptions: { windowSize, selection: cheapLLMSelection, conciergePolicy } })',
    "runDetached('summary-check', () => checkAndGenerateSummaryIfNeeded(chatId, options.chatSettings.cheapLLMSettings!, profiles))",
  ],
  passes: [
    'triggerAsyncCompression({ chatId, compressionOptions: { windowSize }, route: { chat, connectionProfile, availableProfiles } })',
    'const answer = await maybeConfirmAnswer({ reply, cheapLLMSelection, conciergePolicy })',
  ],
})

defineFence({
  name: 'a settings card that draws the chat settings without their failed branch',
  door: '`qt-with-chat-settings` (`WITH_CHAT_SETTINGS`): a card that lays the row over its own defaults shows them as the person\'s choices when the row could not be read',
  roots: ['web/src/app/surfaces/settings-cards'],
  sees: ['web/src/app/surfaces/settings-cards/chat/core-whisper-card.ts', 'web/src/app/surfaces/settings-cards/system/auto-lock-card.ts'],
  find: (file) => (file.code.includes('<qt-with-chat-settings') ? [] : [...file.code.matchAll(/\binjectChatSettings\(/g)])
    .map((match) => hitAt(file, match.index, match[0].length)),
  catches: ['private readonly row = injectChatSettings();'],
  passes: [
    'protected readonly writer = injectChatSettingsMutation();',
    'const template = `<qt-with-chat-settings></qt-with-chat-settings>`; const row = injectChatSettings();',
  ],
})
