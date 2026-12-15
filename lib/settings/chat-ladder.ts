/**
 * The chat-setting ladder — every per-chat setting that inherits, in one table.
 *
 * A setting a chat may leave unset is resolved by walking rungs: the chat, its
 * project, a character, the instance, and last a default. Each setting is one
 * row of `CHAT_SETTING_LADDER`, which names only the rungs that setting has,
 * in the order they are read, and its default. `resolveChatSetting` answers
 * the value and the rung it came from; `chatSettingCandidates` lists every
 * rung that holds a value, in order, for a caller that must also check a
 * candidate can be used (a provider that is installed, a profile with a key);
 * `walkChatSetting` does that walk itself, loading a rung's source only when
 * the walk reaches it.
 *
 * The rung readers go through codecs over the stored columns: NULL (or
 * absent) is "unset" for the nullable booleans and the numbers,
 * `answerConfirmationOverride` maps `'ON'` / `'OFF'` / NULL to on / off /
 * unset, and an empty profile or provider id is unset. "Character" is
 * whichever character the caller passes: the responding one for a per-turn
 * setting, the primary (first LLM-controlled) one elsewhere.
 *
 * A setting copied onto a chat at creation (`timing: 'creation'`) reads the
 * create request on its chat rung when there is one, and the chat's stored
 * value otherwise.
 *
 * Pure and client-safe: no I/O, no logging. The server-side loader for a
 * chat's context is `chat-ladder-context.ts`.
 *
 * Every row reads its rungs in the rule's order (owner decision 11): chat,
 * then project, then character, then instance, then the default, resolved at
 * use. A row names only the rungs its setting has.
 *
 * `resolveInheritedChatSettings` answers what Inherit would give for every
 * live setting (the chat rung skipped), with the rung it comes from: the chat
 * GET returns it so the Salon sidebar can say where an inherited value comes
 * from. `resolveChatSettingWithInherited` puts a chat's own value back on top.
 *
 * Design of record: docs/developer/features/complete/refactor-4-17-settings-and-inheritance.md §5.7
 *
 * @module lib/settings/chat-ladder
 */

import type { TimestampConfig } from '@/lib/schemas/settings.types'

/** Where a resolved value came from. `default` is the setting's own fallback. */
export type Rung = 'chat' | 'project' | 'character' | 'instance' | 'default'

/** A rung that reads a stored value. */
export type LadderRung = Exclude<Rung, 'default'>

/** The chat's own fields the ladder reads (a chat row, or the client's copy of one). */
export interface ChatLike {
  agentModeEnabled?: boolean | null
  answerConfirmationOverride?: string | null
  coreWhisperEnabled?: boolean | null
  coreWhisperInterval?: number | null
  webSearchProviderName?: string | null
  alertCharactersOfLanternImages?: boolean | null
  showThinking?: boolean | null
  turnSkippingEnabled?: boolean | null
  scheduleFreshnessWindowMs?: number | null
  imageProfileId?: string | null
  timestampConfig?: TimestampConfig | null
  roleplayTemplateId?: string | null
  avatarGenerationEnabled?: boolean | null
}

/** The project fields the ladder reads. */
export interface ProjectLike {
  defaultAgentModeEnabled?: boolean | null
  answerConfirmationOverride?: string | null
  webSearchProviderName?: string | null
  defaultAlertCharactersOfLanternImages?: boolean | null
  defaultImageProfileId?: string | null
  brahmaConnectionProfileId?: string | null
  defaultRoleplayTemplateId?: string | null
  defaultAvatarGenerationEnabled?: boolean | null
  defaultDisabledTools?: string[] | null
  defaultDisabledToolGroups?: string[] | null
}

/** The character fields the ladder reads. */
export interface CharacterLike {
  defaultAgentModeEnabled?: boolean | null
  coreWhisperEnabled?: boolean | null
  defaultTimestampConfig?: TimestampConfig | null
  defaultImageProfileId?: string | null
}

/**
 * The instance fields the ladder reads: the preferences `getInstanceSettings()`
 * answers, plus the two setting keys with a rung (`webSearch`, `brahmaConsole`),
 * which their own getters read.
 */
export interface InstanceLike {
  agentModeSettings?: { defaultEnabled?: boolean | null } | null
  answerConfirmationSettings?: { enabled?: boolean | null } | null
  coreWhisper?: { enabled?: boolean | null; interval?: number | null } | null
  webSearch?: { providerName?: string | null } | null
  thinkingDisplay?: { defaultVisible?: boolean | null } | null
  autonomousRoomSettings?: { defaultFreshnessWindowMs?: number | null } | null
  storyBackgroundsSettings?: { defaultImageProfileId?: string | null } | null
  brahmaConsole?: { inlineConnectionProfileId?: string | null } | null
  defaultTimestampConfig?: TimestampConfig | null
  defaultRoleplayTemplateId?: string | null
  compositionModeDefault?: boolean | null
}

/** A create request's fields that take the chat rung at creation. */
export interface ChatRequestLike {
  timestampConfig?: TimestampConfig | null
  imageProfileId?: string | null
  roleplayTemplateId?: string | null
  avatarGenerationEnabled?: boolean | null
}

/** What the ladder reads from. Every source is optional: an absent one has no value. */
export interface ChatSettingContext {
  chat?: ChatLike | null
  project?: ProjectLike | null
  character?: CharacterLike | null
  instance?: InstanceLike | null
  /** The instance's default image profile, when it can draw (has a key). */
  instanceDefaultImageProfileId?: string | null
  /** The create request; takes the chat rung of a `creation` setting. */
  request?: ChatRequestLike | null
}

/** The value each setting resolves to. */
export interface ChatSettingValues {
  agentMode: boolean
  answerConfirmation: boolean
  coreWhisperEnabled: boolean
  coreWhisperInterval: number
  webSearchProvider: string | null
  lanternImageAlerts: boolean
  showThinking: boolean
  turnSkipping: boolean
  freshnessWindowMs: number
  storyBackgroundImageProfile: string | null
  brahmaInlineProfile: string | null
  timestampConfig: TimestampConfig | null
  imageProfile: string | null
  roleplayTemplate: string | null
  avatarGeneration: boolean | null
  disabledTools: { disabledTools: string[]; disabledToolGroups: string[] }
  compositionMode: boolean
}

export type ChatSettingName = keyof ChatSettingValues
export type ChatSettingValue<N extends ChatSettingName> = ChatSettingValues[N]

/** One rung of one setting: its reader answers `undefined` when the rung is unset. */
export interface LadderStep<V> {
  rung: LadderRung
  read: (ctx: ChatSettingContext) => V | undefined
}

export interface LadderEntry<V> {
  /** `live`: resolved at use. `creation`: resolved once and copied onto the chat. */
  timing: 'live' | 'creation'
  /** The rungs this setting has, in the order they are read. */
  rungs: ReadonlyArray<LadderStep<V>>
  /** The value when no rung is set. */
  fallback: (ctx: ChatSettingContext) => V
}

/** Twelve hours: the autonomous room freshness window when neither the room nor the instance sets one. */
export const DEFAULT_FRESHNESS_WINDOW_MS = 12 * 60 * 60 * 1000

/** The Core whisper cadence (turns) when neither the chat nor the instance sets one. */
export const DEFAULT_CORE_WHISPER_INTERVAL = 12

// ---------------------------------------------------------------------------
// Codecs over the stored columns
// ---------------------------------------------------------------------------

/** A nullable column: NULL and absent are unset. */
function nullable<T>(value: T | null | undefined): T | undefined {
  return value === null || value === undefined ? undefined : value
}

/** A boolean a nullable column holds: anything but a boolean is unset. */
function nullableBoolean(value: boolean | null | undefined): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

/** An id or name: empty is unset. */
function nonEmpty(value: string | null | undefined): string | undefined {
  return value ? value : undefined
}

/** `answerConfirmationOverride`: `'ON'` → on, `'OFF'` → off, anything else unset. */
export function decodeOnOffOverride(value: string | null | undefined): boolean | undefined {
  if (value === 'ON') return true
  if (value === 'OFF') return false
  return undefined
}

/** The chat rung's source for a `creation` setting: the request, else the chat. */
function creationSource(ctx: ChatSettingContext): ChatRequestLike | ChatLike | null | undefined {
  return ctx.request ?? ctx.chat
}

/** A request field a present key decides, an explicit null included. */
function present<T>(value: T | undefined): T | undefined {
  return value === undefined ? undefined : value
}

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

type Ladder = { [N in ChatSettingName]: LadderEntry<ChatSettingValues[N]> }

export const CHAT_SETTING_LADDER: Ladder = {
  // 1. chat → project → character → instance → off
  agentMode: {
    timing: 'live',
    rungs: [
      { rung: 'chat', read: (ctx) => nullableBoolean(ctx.chat?.agentModeEnabled) },
      { rung: 'project', read: (ctx) => nullableBoolean(ctx.project?.defaultAgentModeEnabled) },
      { rung: 'character', read: (ctx) => nullableBoolean(ctx.character?.defaultAgentModeEnabled) },
      { rung: 'instance', read: (ctx) => nullableBoolean(ctx.instance?.agentModeSettings?.defaultEnabled) },
    ],
    fallback: () => false,
  },
  // 2. chat → project → instance → off (no character)
  answerConfirmation: {
    timing: 'live',
    rungs: [
      { rung: 'chat', read: (ctx) => decodeOnOffOverride(ctx.chat?.answerConfirmationOverride) },
      { rung: 'project', read: (ctx) => decodeOnOffOverride(ctx.project?.answerConfirmationOverride) },
      { rung: 'instance', read: (ctx) => nullableBoolean(ctx.instance?.answerConfirmationSettings?.enabled) },
    ],
    fallback: () => false,
  },
  // 3. chat → character → instance → on (no project)
  coreWhisperEnabled: {
    timing: 'live',
    rungs: [
      { rung: 'chat', read: (ctx) => nullableBoolean(ctx.chat?.coreWhisperEnabled) },
      { rung: 'character', read: (ctx) => nullableBoolean(ctx.character?.coreWhisperEnabled) },
      { rung: 'instance', read: (ctx) => nullableBoolean(ctx.instance?.coreWhisper?.enabled) },
    ],
    fallback: () => true,
  },
  // 4. chat → instance → 12 turns (no project, no character)
  coreWhisperInterval: {
    timing: 'live',
    rungs: [
      { rung: 'chat', read: (ctx) => nullable(ctx.chat?.coreWhisperInterval) },
      { rung: 'instance', read: (ctx) => nullable(ctx.instance?.coreWhisper?.interval) },
    ],
    fallback: () => DEFAULT_CORE_WHISPER_INTERVAL,
  },
  // 5. chat → project → instance → automatic (no character); the caller passes
  //    over a provider that cannot run, so it walks the candidates.
  webSearchProvider: {
    timing: 'live',
    rungs: [
      { rung: 'chat', read: (ctx) => nonEmpty(ctx.chat?.webSearchProviderName) },
      { rung: 'project', read: (ctx) => nonEmpty(ctx.project?.webSearchProviderName) },
      { rung: 'instance', read: (ctx) => nonEmpty(ctx.instance?.webSearch?.providerName) },
    ],
    fallback: () => null,
  },
  // 6. chat → project → off (no character, no instance setting)
  lanternImageAlerts: {
    timing: 'live',
    rungs: [
      { rung: 'chat', read: (ctx) => nullableBoolean(ctx.chat?.alertCharactersOfLanternImages) },
      { rung: 'project', read: (ctx) => nullableBoolean(ctx.project?.defaultAlertCharactersOfLanternImages) },
    ],
    fallback: () => false,
  },
  // 7. chat → instance → on
  showThinking: {
    timing: 'live',
    rungs: [
      { rung: 'chat', read: (ctx) => nullableBoolean(ctx.chat?.showThinking) },
      { rung: 'instance', read: (ctx) => nullableBoolean(ctx.instance?.thinkingDisplay?.defaultVisible) },
    ],
    fallback: () => true,
  },
  // 8. chat → on
  turnSkipping: {
    timing: 'live',
    rungs: [
      { rung: 'chat', read: (ctx) => nullableBoolean(ctx.chat?.turnSkippingEnabled) },
    ],
    fallback: () => true,
  },
  // 9. chat → instance → 12 h
  freshnessWindowMs: {
    timing: 'live',
    rungs: [
      { rung: 'chat', read: (ctx) => nullable(ctx.chat?.scheduleFreshnessWindowMs) },
      { rung: 'instance', read: (ctx) => nullable(ctx.instance?.autonomousRoomSettings?.defaultFreshnessWindowMs) },
    ],
    fallback: () => DEFAULT_FRESHNESS_WINDOW_MS,
  },
  // 10. chat → project → instance Story Backgrounds profile → instance
  //     default image profile. The caller checks each candidate can draw.
  //     (Before 4.17 the Story Backgrounds profile came ahead of the project's.)
  storyBackgroundImageProfile: {
    timing: 'live',
    rungs: [
      { rung: 'chat', read: (ctx) => nonEmpty(ctx.chat?.imageProfileId) },
      { rung: 'project', read: (ctx) => nonEmpty(ctx.project?.defaultImageProfileId) },
      { rung: 'instance', read: (ctx) => nonEmpty(ctx.instance?.storyBackgroundsSettings?.defaultImageProfileId) },
    ],
    fallback: (ctx) => ctx.instanceDefaultImageProfileId ?? null,
  },
  // 11. project → instance → the default connection profile (null here: the
  //     caller finds it). No chat, no character.
  brahmaInlineProfile: {
    timing: 'live',
    rungs: [
      { rung: 'project', read: (ctx) => nonEmpty(ctx.project?.brahmaConnectionProfileId) },
      { rung: 'instance', read: (ctx) => nonEmpty(ctx.instance?.brahmaConsole?.inlineConnectionProfileId) },
    ],
    fallback: () => null,
  },
  // 12. request → character → instance (no project); copied at creation. At
  //     use, a chat's own value, else the instance's.
  timestampConfig: {
    timing: 'creation',
    rungs: [
      { rung: 'chat', read: (ctx) => nullable(creationSource(ctx)?.timestampConfig) },
      { rung: 'character', read: (ctx) => nullable(ctx.character?.defaultTimestampConfig) },
      { rung: 'instance', read: (ctx) => nullable(ctx.instance?.defaultTimestampConfig) },
    ],
    fallback: () => null,
  },
  // 13. request (an explicit null included) → project → character → the
  //     instance's default image profile; copied at creation.
  imageProfile: {
    timing: 'creation',
    rungs: [
      { rung: 'chat', read: (ctx) => present(creationSource(ctx)?.imageProfileId) },
      { rung: 'project', read: (ctx) => nullable(ctx.project?.defaultImageProfileId) },
      { rung: 'character', read: (ctx) => nullable(ctx.character?.defaultImageProfileId) },
    ],
    fallback: (ctx) => ctx.instanceDefaultImageProfileId ?? null,
  },
  // 14. request (an explicit null included) → project → instance (the
  //     character's field is never read); copied at creation.
  roleplayTemplate: {
    timing: 'creation',
    rungs: [
      { rung: 'chat', read: (ctx) => present(creationSource(ctx)?.roleplayTemplateId) },
      { rung: 'project', read: (ctx) => nonEmpty(ctx.project?.defaultRoleplayTemplateId) },
      { rung: 'instance', read: (ctx) => nonEmpty(ctx.instance?.defaultRoleplayTemplateId) },
    ],
    fallback: () => null,
  },
  // 15. request → project → not set (reads as off); copied at creation. An
  //     autonomous room is always off: the caster says so, not the ladder.
  avatarGeneration: {
    timing: 'creation',
    rungs: [
      { rung: 'chat', read: (ctx) => nullableBoolean(creationSource(ctx)?.avatarGenerationEnabled) },
      { rung: 'project', read: (ctx) => nullableBoolean(ctx.project?.defaultAvatarGenerationEnabled) },
    ],
    fallback: () => null,
  },
  // 16. project → none; copied at creation.
  disabledTools: {
    timing: 'creation',
    rungs: [
      {
        rung: 'project',
        read: (ctx) => {
          const project = ctx.project
          if (!project || (!project.defaultDisabledTools && !project.defaultDisabledToolGroups)) return undefined
          return {
            disabledTools: project.defaultDisabledTools || [],
            disabledToolGroups: project.defaultDisabledToolGroups || [],
          }
        },
      },
    ],
    fallback: () => ({ disabledTools: [], disabledToolGroups: [] }),
  },
  // 17. instance → off; copied at creation.
  compositionMode: {
    timing: 'creation',
    rungs: [
      { rung: 'instance', read: (ctx) => nullableBoolean(ctx.instance?.compositionModeDefault) },
    ],
    fallback: () => false,
  },
}

/** The settings, in table order. */
export const CHAT_SETTING_NAMES = Object.keys(CHAT_SETTING_LADDER) as ChatSettingName[]

/** A value and the rung it came from. */
export interface ResolvedChatSetting<N extends ChatSettingName> {
  value: ChatSettingValue<N>
  source: Rung
}

export interface ResolveChatSettingOptions {
  /** Rungs to pass over, as if unset (`['chat']` answers what Inherit would give). */
  skip?: ReadonlyArray<Rung>
}

/** Every rung of `name` that holds a value, in the order they are read; the default is not listed. */
export function chatSettingCandidates<N extends ChatSettingName>(
  name: N,
  ctx: ChatSettingContext,
  opts: ResolveChatSettingOptions = {},
): Array<ResolvedChatSetting<N>> {
  const entry = CHAT_SETTING_LADDER[name] as LadderEntry<ChatSettingValue<N>>
  const candidates: Array<ResolvedChatSetting<N>> = []
  for (const step of entry.rungs) {
    if (opts.skip?.includes(step.rung)) continue
    const value = step.read(ctx)
    if (value !== undefined) candidates.push({ value, source: step.rung })
  }
  return candidates
}

/** The value of `name` for this context: the first rung that holds one, else the default. */
export function resolveChatSetting<N extends ChatSettingName>(
  name: N,
  ctx: ChatSettingContext,
  opts: ResolveChatSettingOptions = {},
): ResolvedChatSetting<N> {
  const [first] = chatSettingCandidates(name, ctx, opts)
  if (first) return first
  const entry = CHAT_SETTING_LADDER[name] as LadderEntry<ChatSettingValue<N>>
  return { value: entry.fallback(ctx), source: 'default' }
}

// ---------------------------------------------------------------------------
// What Inherit gives, and where it comes from
// ---------------------------------------------------------------------------

/** The settings resolved at use (`timing: 'live'`); a chat's Inherit choice follows them. */
export type LiveChatSettingName =
  | 'agentMode'
  | 'answerConfirmation'
  | 'coreWhisperEnabled'
  | 'coreWhisperInterval'
  | 'webSearchProvider'
  | 'lanternImageAlerts'
  | 'showThinking'
  | 'turnSkipping'
  | 'freshnessWindowMs'
  | 'storyBackgroundImageProfile'
  | 'brahmaInlineProfile'

/** The live settings, in table order. `chat-ladder.test.ts` holds it to the table's timings. */
export const LIVE_CHAT_SETTING_NAMES: ReadonlyArray<LiveChatSettingName> = [
  'agentMode',
  'answerConfirmation',
  'coreWhisperEnabled',
  'coreWhisperInterval',
  'webSearchProvider',
  'lanternImageAlerts',
  'showThinking',
  'turnSkipping',
  'freshnessWindowMs',
  'storyBackgroundImageProfile',
  'brahmaInlineProfile',
]

/**
 * What a chat's Inherit choice gives for one setting: the value, the rung it
 * comes from, and for a project or character rung that row's name.
 */
export interface InheritedChatSetting<N extends ChatSettingName = ChatSettingName> {
  value: ChatSettingValue<N>
  source: Rung
  sourceName?: string
}

/** What Inherit gives for every live setting. */
export type InheritedChatSettings = { [N in LiveChatSettingName]: InheritedChatSetting<N> }

/** The names of the rows on the project and character rungs, for `sourceName`. */
export interface InheritedSourceNames {
  project?: string | null
  character?: string | null
}

/**
 * What Inherit would give for every live setting: each resolved with the chat
 * rung skipped, with its source and, for a project or character, that row's
 * name. The first set rung wins, as `resolveChatSetting` answers; a caller that
 * passes over unusable candidates at use (web search, the two profiles) may
 * end up elsewhere.
 */
export function resolveInheritedChatSettings(
  ctx: ChatSettingContext,
  names: InheritedSourceNames = {},
): InheritedChatSettings {
  const result = {} as Record<LiveChatSettingName, InheritedChatSetting>
  for (const name of LIVE_CHAT_SETTING_NAMES) {
    const resolved = resolveChatSetting(name, ctx, { skip: ['chat'] })
    const sourceName = resolved.source === 'project' || resolved.source === 'character'
      ? names[resolved.source] ?? undefined
      : undefined
    result[name] = sourceName ? { ...resolved, sourceName } : { ...resolved }
  }
  return result as InheritedChatSettings
}

/**
 * A live setting's value for a chat: the chat's own value when it has one
 * (read through the chat rung's codec), else what Inherit gives. For the
 * client, which holds the chat and the GET's `inheritedSettings` but not the
 * project, character or instance rows.
 */
export function resolveChatSettingWithInherited<N extends LiveChatSettingName>(
  name: N,
  chat: ChatLike | null | undefined,
  inherited: InheritedChatSetting<N> | null | undefined,
): InheritedChatSetting<N> | null {
  const own = chatSettingCandidates(name, { chat }).find((c) => c.source === 'chat')
  if (own) return own
  return inherited ?? null
}

/** Loaders for context the walk reads only when it reaches the rung that needs it. */
export interface ChatSettingLoaders {
  project?: () => Promise<ProjectLike | null | undefined>
  character?: () => Promise<CharacterLike | null | undefined>
  instance?: () => Promise<InstanceLike | null | undefined>
  /** Loaded when the walk reaches the default of a setting whose default reads it. */
  instanceDefaultImageProfileId?: () => Promise<string | null | undefined>
}

/**
 * Walk `name`'s rungs in order and hand each value to `accept`; the first
 * thing `accept` answers (anything but `undefined`) is the result. The
 * default is offered last, with source `'default'`. A rung's source that the
 * context lacks is loaded by its loader when the walk reaches it, so a walk
 * that ends early reads nothing more. Answers null when nothing is accepted.
 */
export async function walkChatSetting<N extends ChatSettingName, R>(
  name: N,
  ctx: ChatSettingContext,
  accept: (value: ChatSettingValue<N>, source: Rung) => Promise<R | undefined> | R | undefined,
  loaders: ChatSettingLoaders = {},
  opts: ResolveChatSettingOptions = {},
): Promise<{ value: R; source: Rung } | null> {
  const entry = CHAT_SETTING_LADDER[name] as LadderEntry<ChatSettingValue<N>>
  let current: ChatSettingContext = ctx
  for (const step of entry.rungs) {
    if (opts.skip?.includes(step.rung)) continue
    if (step.rung !== 'chat') {
      const loader = loaders[step.rung]
      if (current[step.rung] === undefined && loader) {
        current = { ...current, [step.rung]: (await loader()) ?? null }
      }
    }
    const value = step.read(current)
    if (value === undefined) continue
    const accepted = await accept(value, step.rung)
    if (accepted !== undefined) return { value: accepted, source: step.rung }
  }
  if (opts.skip?.includes('default')) return null
  if (current.instanceDefaultImageProfileId === undefined && loaders.instanceDefaultImageProfileId) {
    current = { ...current, instanceDefaultImageProfileId: (await loaders.instanceDefaultImageProfileId()) ?? null }
  }
  const accepted = await accept(entry.fallback(current), 'default')
  return accepted === undefined ? null : { value: accepted, source: 'default' }
}

/**
 * The project, character and instance fields the ladder reads, for the
 * grep-test that keeps a second ladder from appearing
 * (`__tests__/unit/lib/settings/chat-ladder-chokepoint.test.ts`). `path` is
 * the field as code reads it (`group.field` for a field inside an instance
 * key); `sharedWithChat` marks a name the chat row uses too, which the test
 * finds only on a receiver named for the project or character.
 */
export const LADDER_RUNG_FIELDS: ReadonlyArray<{
  setting: ChatSettingName
  rung: 'project' | 'character' | 'instance'
  path: string
  sharedWithChat?: boolean
}> = [
  { setting: 'agentMode', rung: 'project', path: 'defaultAgentModeEnabled' },
  { setting: 'agentMode', rung: 'character', path: 'defaultAgentModeEnabled' },
  { setting: 'agentMode', rung: 'instance', path: 'agentModeSettings.defaultEnabled' },
  { setting: 'answerConfirmation', rung: 'project', path: 'answerConfirmationOverride', sharedWithChat: true },
  { setting: 'answerConfirmation', rung: 'instance', path: 'answerConfirmationSettings.enabled' },
  { setting: 'coreWhisperEnabled', rung: 'character', path: 'coreWhisperEnabled', sharedWithChat: true },
  { setting: 'coreWhisperEnabled', rung: 'instance', path: 'coreWhisper.enabled' },
  { setting: 'coreWhisperInterval', rung: 'instance', path: 'coreWhisper.interval' },
  { setting: 'webSearchProvider', rung: 'project', path: 'webSearchProviderName', sharedWithChat: true },
  { setting: 'webSearchProvider', rung: 'instance', path: 'webSearch.providerName' },
  { setting: 'lanternImageAlerts', rung: 'project', path: 'defaultAlertCharactersOfLanternImages' },
  { setting: 'showThinking', rung: 'instance', path: 'thinkingDisplay.defaultVisible' },
  { setting: 'freshnessWindowMs', rung: 'instance', path: 'autonomousRoomSettings.defaultFreshnessWindowMs' },
  { setting: 'storyBackgroundImageProfile', rung: 'project', path: 'defaultImageProfileId' },
  { setting: 'storyBackgroundImageProfile', rung: 'instance', path: 'storyBackgroundsSettings.defaultImageProfileId' },
  { setting: 'brahmaInlineProfile', rung: 'project', path: 'brahmaConnectionProfileId' },
  { setting: 'brahmaInlineProfile', rung: 'instance', path: 'brahmaConsole.inlineConnectionProfileId' },
  { setting: 'timestampConfig', rung: 'character', path: 'defaultTimestampConfig' },
  { setting: 'timestampConfig', rung: 'instance', path: 'defaultTimestampConfig' },
  { setting: 'imageProfile', rung: 'project', path: 'defaultImageProfileId' },
  { setting: 'imageProfile', rung: 'character', path: 'defaultImageProfileId' },
  { setting: 'roleplayTemplate', rung: 'project', path: 'defaultRoleplayTemplateId' },
  { setting: 'roleplayTemplate', rung: 'instance', path: 'defaultRoleplayTemplateId' },
  { setting: 'avatarGeneration', rung: 'project', path: 'defaultAvatarGenerationEnabled' },
  { setting: 'disabledTools', rung: 'project', path: 'defaultDisabledTools' },
  { setting: 'disabledTools', rung: 'project', path: 'defaultDisabledToolGroups' },
  { setting: 'compositionMode', rung: 'instance', path: 'compositionModeDefault' },
]
