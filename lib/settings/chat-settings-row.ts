/**
 * The chat-settings row (`/api/v1/settings/chat`): its shape, its one request
 * and its cache read, shared by React's `useChatSettingsQuery` /
 * `useChatSettingsMutation` (`hooks/`) and the Angular app's
 * `injectChatSettings` / `injectChatSettingsMutation`
 * (`web/src/app/data/chat-settings.ts`).
 *
 * The nested shapes are the server's (`lib/schemas/settings.types.ts`), so the
 * client cannot drift from what the server stores. Nested objects are sent
 * whole: the route replaces a nested key, it does not deep-merge one.
 *
 * Client-safe: one runtime import, the fetcher.
 *
 * @module lib/settings/chat-settings-row
 */

import type { QueryClient } from '@tanstack/query-core'

import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import type { AvatarDisplayMode } from '@/lib/schemas/common.types'
import type {
  AgentModeSettings,
  AnswerConfirmationSettings,
  AutoLockSettings,
  AutonomousRoomSettings,
  CheapLLMSettings,
  ConciergeSettings,
  ContextCompressionSettings,
  CoreWhisperSettings,
  DynamicBackgroundsSettings,
  ImpersonationVoiceMode,
  LLMLoggingSettings,
  MemoryCascadePreferences,
  SmartTypographySettings,
  StoryBackgroundsSettings,
  ThinkingDisplaySettings,
  TimestampConfig,
  TokenDisplaySettings,
  WardrobeImageSettings,
} from '@/lib/schemas/settings.types'

/** The one address of the row. */
export const CHAT_SETTINGS_URL = '/api/v1/settings/chat'

export type AvatarDisplayStyle = 'CIRCULAR' | 'RECTANGULAR'

export interface ChatSettings {
  id: string
  userId: string
  avatarDisplayMode: AvatarDisplayMode
  avatarDisplayStyle: AvatarDisplayStyle
  cheapLLMSettings: CheapLLMSettings
  imageDescriptionProfileId?: string | null
  defaultTimestampConfig?: TimestampConfig
  memoryCascadePreferences?: MemoryCascadePreferences
  tokenDisplaySettings?: TokenDisplaySettings
  contextCompressionSettings?: ContextCompressionSettings
  llmLoggingSettings?: LLMLoggingSettings
  /** Auto-detect RNG patterns (dice rolls, coin flips) in user messages and execute them automatically */
  autoDetectRng?: boolean
  /** Whether Pascal's custom pseudo-tools are offered to models and the composer gutter button is shown */
  customTools?: boolean
  /** Whether a custom tool's trigger phrases, said by anyone in a chat, run it automatically with its defaults */
  customToolTriggers?: boolean
  /** Whether a custom tool marked intervenable is held for the operator's say-so before Pascal announces it */
  customToolIntervention?: boolean
  /** Whether new chats start in composition mode by default */
  compositionModeDefault?: boolean
  /** Whether browser spellcheck is enabled in the composer and rich-text Document Mode editor */
  composerSpellcheck?: boolean
  /** Whether the `:` emoji typeahead fires in the composer and Document Mode editor (the toolbar picker is not gated by this) */
  composerEmoji?: boolean
  /** Whether the `\` Unicode typeahead fires in the composer and Document Mode editor (the toolbar picker is not gated by this) */
  composerUnicode?: boolean
  /** Whether `/` opens the slash-command menu in the Salon composer (the gutter buttons and sidebar are not gated by this) */
  composerSlashCommands?: boolean
  /** Whether `#` opens the document menu in the Salon composer and the Document Mode editor (a reference already in the text is not affected) */
  composerDocReferences?: boolean
  /** What happens to a line typed while impersonating a character: posts as typed ('off'), opens the review dialog without a model call ('ask'), or opens it and restates at once ('always') */
  impersonationVoiceMode?: ImpersonationVoiceMode
  /** Master switch for user-defined word-boundary text replacements in the composer and Document Mode editor */
  textReplacementsEnabled?: boolean
  /** Whether the Salon auto-scrolls to the newest message when a response completes (only when already near the bottom) */
  autoScrollOnResponseComplete?: boolean
  /** Agent mode settings for iterative tool use with self-correction */
  agentModeSettings?: AgentModeSettings
  /** Story backgrounds settings for AI-generated chat backgrounds */
  storyBackgroundsSettings?: StoryBackgroundsSettings
  /** The image profile that draws wardrobe item pictures */
  wardrobeImageSettings?: WardrobeImageSettings
  /** The changing collage behind the home, project and character pages */
  dynamicBackgrounds?: DynamicBackgroundsSettings
  /** The Concierge: failover, the uncensored desk, display, and the optional pre-screen */
  conciergeSettings?: ConciergeSettings
  /** Default IANA timezone for timestamp formatting */
  timezone?: string | null
  /** 4.6 Private Character Rooms — user-level defaults */
  autonomousRoomSettings?: AutonomousRoomSettings
  /** Aurora's Core whisper — global defaults */
  coreWhisper?: CoreWhisperSettings
  /** Thinking / reasoning display — global defaults. DISPLAY ONLY. */
  thinkingDisplay?: ThinkingDisplaySettings
  /** Answer confirmation — global default for the Salon consistency check. */
  answerConfirmationSettings?: AnswerConfirmationSettings
  /** Smart typography — render-time curly quotes plus type-time dashes/ellipsis. */
  smartTypographySettings?: SmartTypographySettings
  /** The roleplay template a new chat starts with */
  defaultRoleplayTemplateId?: string | null
  /** Lock the app after a stretch of idleness (requires a passphrase) */
  autoLockSettings?: AutoLockSettings
  createdAt: string
  updatedAt: string
}

/** A partial settings write: top-level keys, each sent whole. */
export type ChatSettingsPatch = Partial<ChatSettings>

/** The toast's fallback when a save fails and the server gives no sentence of its own. */
export const CHAT_SETTINGS_SAVE_FAILURE = 'The settings could not be saved'

/** The plain request, for callers outside a component (the setup wizard). Throws `ApiFetchError`. */
export function putChatSettings(patch: ChatSettingsPatch, signal?: AbortSignal): Promise<ChatSettings> {
  return apiFetch<ChatSettings>(CHAT_SETTINGS_URL, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
    signal,
  })
}

/** The cached row as of now — read at call time, so a merge sees earlier optimistic writes. */
export function readChatSettings(queryClient: QueryClient): ChatSettings | undefined {
  return queryClient.getQueryData<ChatSettings>(queryKeys.settings.chat)
}
