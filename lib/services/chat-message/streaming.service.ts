/**
 * Streaming Service
 *
 * Handles the streaming response from LLM providers,
 * including chunk processing and stream management.
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { createLLMProvider, type LLMMessage } from '@/lib/llm'
import { buildToolsForProvider, checkModelSupportsTools, type DocToolsMode, type ResearchKitMode } from '@/lib/tools'
import { resolveToolMode } from '@/lib/tools/pseudo-tool-support'
import { fitToolsToBudget } from '@/lib/tools/tool-budget'
import { getRecommendedContextAllocation, learnContextWindow } from '@/lib/llm/model-context-data'
import { logLLMCall } from '@/lib/services/llm-logging.service'
import { normalizeContentBlockFormat } from '@/lib/llm/message-formatter'
import { computeRequestPrefixHashes } from '@/lib/llm/cache-prefix-hashes'
import { buildCharacterCacheKey } from '@/lib/llm/cache-key'
import { resolveSamplingParams } from '@/lib/llm/sampling-params'
import { nativeWebSearchSupported } from '@/lib/llm/native-web-search'
import { profileAllowsTools } from '@/lib/llm/profile-tools'
import { endedWithoutFinishReason, extractFinishReason } from '@/lib/llm/extract-finish-reason'
import { detectToolCalls } from '@/lib/chat/tool-executor'
import { withStallWatchdog } from '@/lib/llm/stream-watchdog'
import { currentTurnStopSignal } from '@/lib/chat/turn-control'
import { currentRunStopSignal, RunStoppedError } from '@/lib/process/stoppable-runs'
import { resolveCustomToolRoster, type RosterContext, type DiscoveredCustomTool } from '@/lib/pascal/custom-tools'
import type { ConnectionProfile, ImageProfile, MessageEvent } from '@/lib/schemas/types'
import type { LLMLogType } from '@/lib/schemas/llm-log.types'
import type { UniversalTool } from '@quilltap/plugin-sdk'
import type { FallbackResult } from '@/lib/chat/file-attachment-fallback'
import type { StreamingResult, StreamingState, ReasoningSegment } from './types'
import type { StorytellerBid, StorytellerRound } from '@/lib/schemas/storyteller.types'
import {
  encodeFrame,
  type ChainCompleteFrame,
  type ConfirmationResultFrame,
  type DoneFrame,
  type ErrorFrame,
  type ResponseStatus,
} from '@/lib/chat/stream-frames'
import { inventoryToolFlags } from '@/lib/tools/inventory-tool-flags'
import { currentToolNames } from '@/lib/tools/former-names'
import { customToolEffectMap } from '@/lib/pascal/tool-effect'
import { stripTransportTags } from '@/lib/chat/image-transport-budget'
import {
  isComputedToolEffect,
  isWithinCeiling,
  maxEffectOfTool,
  offeredTools,
  toolEffectSpecFor,
  type ToolEffect,
  type ToolEffectContext,
  type ToolEffectSpec,
  type ToolOffer,
} from '@/lib/tools/effects'
import { getErrorMessage } from '@/lib/error-utils'
import { countToolSchemaTokens } from '@/lib/tokens/token-counter'
import { ContextWindowExceededError, fitRequestToWindow } from './turn-fit'

const logger = createServiceLogger('StreamingService')

/**
 * LLM streaming options
 */
export interface StreamOptions {
  messages: Array<{
    role: string
    content: string
    attachments?: unknown[]
    name?: string
    thoughtSignature?: string
    reasoningContent?: string
    /**
     * A provider's opaque thinking blocks, set only on an assistant tool-call
     * turn by `buildAssistantToolCallMessages` within one tool loop (#548).
     */
    thinkingBlocks?: unknown[]
    toolCallId?: string
    toolCalls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
    cacheControl?: { type: 'ephemeral' }
  }>
  connectionProfile: ConnectionProfile
  apiKey: string
  modelParams: Record<string, unknown>
  tools: unknown[]
  useNativeWebSearch: boolean
  userId?: string
  messageId?: string
  chatId?: string
  characterId?: string
  /** Optional provider stop sequences. Mapped per-provider into the SDK's
   * native equivalent (OpenAI/Ollama/OpenRouter: `stop`, Anthropic:
   * `stop_sequences`, Google: `stopSequences`). Pseudo-tool strategies that
   * want a hard termination on their closing marker set this. */
  stop?: string[]
  /** LLM log row type for this call. Defaults to `CHAT_MESSAGE`. */
  logType?: LLMLogType
  /**
   * Tool choice. `'none'` offers the tools (so the request's cached prefix
   * matches a real turn's) while asking the model not to call any — the
   * storyteller bid. Providers that ignore it may still return a call; the
   * caller discards it.
   */
  toolChoice?: 'auto' | 'none'
}

/**
 * Stream chunk callback
 */
export type StreamChunkCallback = (chunk: {
  content?: string
  done?: boolean
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }
  cacheUsage?: { cacheCreationInputTokens?: number; cacheReadInputTokens?: number }
  rawProviderUsage?: Record<string, unknown> | null
  attachmentResults?: { sent: string[]; failed: { id: string; error: string }[] }
  rawResponse?: unknown
  thoughtSignature?: string
  reasoningContent?: string
  thinkingBlocks?: unknown[]
}) => void

/**
 * Metadata about a tool's source for hierarchical filtering
 */
interface ToolSourceMetadata {
  pluginName?: string
  subgroupId?: string
}

/**
 * Check if a tool is disabled based on individual tool disabling or group patterns
 *
 * @param toolId The tool's ID (function name)
 * @param disabledTools List of individually disabled tool IDs
 * @param disabledToolGroups List of disabled group patterns (e.g., "plugin:mcp", "plugin:mcp:subgroup:filesystem")
 * @param sourceMetadata Metadata about the tool's source (plugin name, subgroup)
 * @returns true if the tool is disabled
 */
function isToolDisabled(
  toolId: string,
  disabledTools: string[],
  disabledToolGroups: string[],
  sourceMetadata: ToolSourceMetadata
): boolean {
  // Never disable request_full_context - it's a critical safety valve
  if (toolId === 'request_full_context') return false

  // Check individual tool disable
  if (disabledTools.includes(toolId)) return true

  // Check plugin-level disable: "plugin:{pluginName}"
  if (sourceMetadata.pluginName) {
    if (disabledToolGroups.includes(`plugin:${sourceMetadata.pluginName}`)) {
      return true
    }

    // Check subgroup-level disable: "plugin:{pluginName}:subgroup:{subgroupId}"
    if (sourceMetadata.subgroupId) {
      if (disabledToolGroups.includes(`plugin:${sourceMetadata.pluginName}:subgroup:${sourceMetadata.subgroupId}`)) {
        return true
      }
    }
  }

  return false
}

/** Name and description slots of a provider-format tool, whichever shape it takes. */
export function toolNameOf(tool: unknown): string | undefined {
  const toolObj = tool as { function?: { name?: string }; name?: string }
  return toolObj.function?.name || toolObj.name
}

/**
 * Apply an effect ceiling to a built tool list (see `BuildToolsOptions.effectCeiling`).
 */
function applyEffectCeilingToTools(
  tools: unknown[],
  ceiling: ToolEffect,
  ctx: ToolEffectContext
): unknown[] {
  const kept: unknown[] = []
  const dropped: string[] = []
  for (const tool of tools) {
    const name = toolNameOf(tool)
    if (!name) {
      kept.push(tool)
      continue
    }
    const max = maxEffectOfTool(name, ctx)
    if (isWithinCeiling(max, ceiling)) {
      kept.push(tool)
      continue
    }
    const spec = toolEffectSpecFor(name, ctx)
    const note = isComputedToolEffect(spec) ? spec.usesAllowedUnder(ceiling) : null
    if (!note) {
      dropped.push(name)
      continue
    }
    const toolObj = tool as { function?: { description?: string }; description?: string }
    if (toolObj.function) {
      kept.push({ ...toolObj, function: { ...toolObj.function, description: `${toolObj.function.description ?? ''}\n\n${note}` } })
    } else {
      kept.push({ ...toolObj, description: `${toolObj.description ?? ''}\n\n${note}` })
    }
  }
  logger.debug('Effect ceiling applied to tool list', { ceiling, kept: kept.length, dropped })
  return kept
}

/**
 * What a surface asks `buildTools` for. Every flag is opt-in except the three
 * wardrobe / inventory capabilities, which a character holds unless it is
 * explicitly denied (`false`) — the same reading the character columns get.
 */
export interface BuildToolsOptions {
  connectionProfile: ConnectionProfile
  userId: string
  /**
   * Decrypted key for the profile's provider. Lets the native-tool decision
   * read the provider's live catalog; without it only a keyless provider's
   * catalog is read.
   */
  apiKey?: string
  imageProfileId?: string | null
  imageProfile?: ImageProfile | null
  /** Project ID if chat is associated with a project (enables project_info tool) */
  projectId?: string | null
  /** Whether context compression is enabled (enables request_full_context tool) */
  requestFullContext?: boolean
  /** Tool IDs to withhold */
  disabledTools?: string[]
  /** Disabled group patterns (e.g., "plugin:mcp", "plugin:mcp:subgroup:filesystem") */
  disabledToolGroups?: string[]
  /** Whether agent mode is enabled (enables submit_final_response tool) */
  agentModeEnabled?: boolean
  /** Whether this is a multi-character chat (enables whisper tool) */
  isMultiCharacter?: boolean
  /** Whether help tools are enabled for this character (enables help_search, help_settings, help_navigate) */
  helpToolsEnabled?: boolean
  /** wardrobe_list / _read / _wear / _take_off / _rollback / _history (default on) */
  canDressThemselves?: boolean
  /** wardrobe_create / _update / _archive (default on) */
  canCreateOutfits?: boolean
  /** The eight inventory_* tools (default on) */
  canManageInventory?: boolean
  /**
   * Which `doc_*` tools to build: `'full'` (the whole family — chat surfaces
   * with linked stores, the Brahma Console), `'read'` (the read-only five — the
   * Scenario Builder), or `'off'` (the default).
   */
  docToolsMode?: DocToolsMode
  /** Whether the ask_carina tool is enabled for this character */
  askCarinaEnabled?: boolean
  /** read_memory / edit_memory on the character's own memories (`canEditMemories`; default off) */
  canEditMemories?: boolean
  /**
   * Whether to include the always-on "workspace" tool set (mail, annotations,
   * terminal, conversation reading, self-inventory, RNG/state). Defaults to
   * true. The Brahma Console passes false to strip them.
   */
  includeWorkspaceTools?: boolean
  /**
   * When true, the `search` tool is built from its Brahma variant whose schema
   * omits the `memories` source (Brahma Console has no memory access).
   */
  excludeMemorySearch?: boolean
  /**
   * When true, include the read-only `run_sql` tool, and nothing else (the
   * operator's surfaces only). Execution is additionally gated on
   * `operatorSurface` in the tool executor.
   */
  sqlAccess?: boolean
  /**
   * The research kit (`lib/research/`): `'documents'` offers `find_documents`
   * and `list_documents`; `'full'` adds the record lookups. When on,
   * `doc_grep` and `doc_list_files` are withheld. Default `'off'`.
   */
  researchKit?: ResearchKitMode
  /**
   * Pascal's custom-tool roster perspective — the RESPONDING character's, since
   * a character-tier store shadows the farther tiers. Pass it to offer
   * `run_custom`; omit it (the caller's `customTools` setting is off, or the
   * surface has no roster at all) and the tool is never built.
   *
   * The roster is resolved here rather than by the caller so the work happens
   * only once tools are actually being built — a Courier turn or a profile with
   * `allowToolUse: false` returns before a single mount is listed. Deliberately
   * NOT cached across turns: a `.tool.json` edited mid-chat must be live on the
   * next call (see the freshness note atop `lib/pascal/custom-tools.ts`).
   */
  customToolContext?: RosterContext | null
  // Surface-specific narrowing, applied at construction (never a post-filter).
  // Each only ever removes tools relative to the flags above and the profile.
  /** Only these plugin tools are built (e.g. `['curl']`); absent = all configured. */
  pluginToolAllowlist?: string[]
  /** Build the documents/knowledge-only `search` variant (Scenario Builder). */
  documentsOnlySearch?: boolean
  /** `false` withholds `search_web` even when the profile allows it. */
  webSearch?: boolean
  /**
   * `false` forbids the provider's native web search even when the profile
   * asks for it. Absent, it follows `webSearch`: a surface that shuts
   * `search_web` (`webSearch: false`) shuts native search too. A surface whose
   * `search_web` and native search are decided separately (the Scenario
   * Builder, the wardrobe's Import from Instructions) states both.
   */
  nativeWebSearch?: boolean
  /** `false` withholds the stores' `search` tool (it is otherwise on every surface). */
  storeSearch?: boolean
  /**
   * The turn's effect ceiling (a storyteller turn, an autonomous room without
   * destructive permission). A tool whose static effect is above it is
   * dropped; a tool whose effect depends on its input stays listed with one
   * line saying which uses this turn allows. The executor's check is the
   * guarantee; this only spares the model offers it can't use.
   */
  effectCeiling?: ToolEffect
  /**
   * A surface's whole slate (Calliope's `theme_*` tools): exactly these, plus
   * `submit_final_response` under agent mode; every flag above is ignored.
   */
  onlyTools?: readonly UniversalTool[]
  /**
   * The most tokens the tool schemas may take. Absent, it is the profile's
   * own tool budget (`getRecommendedContextAllocation(...).toolSchemas`).
   * `0` sends no tools: the turn's last resort when a request would not
   * otherwise fit the model's window.
   */
  toolBudgetTokens?: number
}

export interface BuiltTools {
  tools: unknown[]
  modelSupportsNativeTools: boolean
  useNativeWebSearch: boolean
  /** Custom tool name → derived effect, for the roster offered this turn (empty when none). */
  customToolEffects: Map<string, ToolEffect>
  /** Plugin / MCP tool name → declared effect, plain or computed (undeclared tools are absent and count as `write`). */
  pluginToolEffects: Map<string, ToolEffectSpec>
  /**
   * The names this seat was offered, for the executor's tool permit: every
   * tool the surface flags, the per-character switches and the chat's
   * disabled tools left standing (taken before the ceiling filter, so a call
   * above the ceiling is refused with the ceiling's own message).
   */
  offer: ToolOffer
  /**
   * Names of the tools left out because the slate cost more than the model's
   * tool budget (`lib/tools/tool-budget.ts`); empty when everything fit.
   */
  withheldForBudget: string[]
}

/**
 * Build tools for the provider
 */
export async function buildTools(options: BuildToolsOptions): Promise<BuiltTools> {
  const {
    connectionProfile,
    userId,
    imageProfileId,
    imageProfile,
    projectId,
    requestFullContext,
    disabledTools = [],
    disabledToolGroups = [],
    agentModeEnabled,
    isMultiCharacter,
    helpToolsEnabled,
    canDressThemselves,
    canCreateOutfits,
    canManageInventory,
    docToolsMode,
    askCarinaEnabled,
    canEditMemories,
    includeWorkspaceTools,
    excludeMemorySearch,
    sqlAccess,
    researchKit,
    customToolContext,
    pluginToolAllowlist,
    documentsOnlySearch,
    webSearch,
    nativeWebSearch,
    storeSearch,
    effectCeiling,
    onlyTools,
  } = options
  const customToolEffects = new Map<string, ToolEffect>()
  let pluginToolEffects = new Map<string, ToolEffectSpec>()
  const provider = await createLLMProvider(
    connectionProfile.provider,
    connectionProfile.baseUrl || undefined
  )

  const modelSupportsNativeTools = await checkModelSupportsTools(
    connectionProfile.provider,
    connectionProfile.modelName,
    userId,
    {
      baseUrl: connectionProfile.baseUrl,
      apiKey: options.apiKey,
      pseudoToolMode: connectionProfile.pseudoToolMode,
    }
  )
  logger.debug('Native tool support resolved for the build', {
    profileId: connectionProfile.id,
    provider: connectionProfile.provider,
    modelName: connectionProfile.modelName,
    modelSupportsNativeTools,
    withKey: !!options.apiKey,
  })

  // Native web search: the profile asks and the provider supports it
  // (`nativeWebSearchSupported`), on a surface that has not shut the web.
  const nativeAllowed = nativeWebSearch ?? (webSearch !== false)
  const useNativeWebSearch = nativeAllowed && nativeWebSearchSupported(connectionProfile, provider)
  logger.debug('Native web search resolved for the turn', { profileId: connectionProfile.id, nativeAllowed, useNativeWebSearch })

  // Profile-level tool override - a profile that allows no tools gets none
  if (!profileAllowsTools(connectionProfile)) {
    logger.debug('Profile allows no tools; the offer is empty', { userId, profileId: connectionProfile.id })
    return { tools: [], modelSupportsNativeTools, useNativeWebSearch, customToolEffects, pluginToolEffects, offer: offeredTools([]), withheldForBudget: [] }
  }

  // Fetch user's plugin tool configurations from database, keyed by each
  // plugin's registry key through the plugin that owns it (#578). Null when they
  // could not be read: no plugin is called for this turn, since its defaults are
  // not its settings (#1080).
  let toolConfigs: Map<string, Record<string, unknown>> | null = null
  try {
    const { loadSavedToolConfigs } = await import('@/lib/plugins/tool-configs')
    toolConfigs = await loadSavedToolConfigs()
  } catch (configError) {
    logger.warn('Failed to load plugin tool configs; plugin tools left out of this turn', {
      userId,
      error: getErrorMessage(configError),
    })
  }

  // Pascal's custom pseudo-tools. Resolved once per turn, at the last possible
  // moment (every early return above skips it entirely). A roster that comes
  // back empty leaves `run_custom` unbuilt — the tool list stays stable for
  // scenes that have no `.tool.json` at all.
  let customTools: DiscoveredCustomTool[] | undefined
  if (customToolContext) {
    try {
      const roster = await resolveCustomToolRoster(customToolContext)
      customTools = [...roster.tools.values()]
      for (const [name, effect] of customToolEffectMap(
        customTools.map((entry) => ({ name: entry.definition.name, definition: entry.definition }))
      )) {
        customToolEffects.set(name, effect)
      }
    } catch (rosterError) {
      // A broken vault must not take the whole turn down — the character simply
      // goes to the table without their custom tools.
      logger.warn('Failed to resolve custom-tool roster; run_custom withheld', {
        chatId: customToolContext.chatId,
        error: getErrorMessage(rosterError),
      })
    }
  }

  // Web search tool is independent of native web search - user can enable both
  let tools = await buildToolsForProvider(connectionProfile.provider, {
    imageGeneration: !!imageProfileId,
    imageProviderType: imageProfile?.provider,
    // A surface may narrow web search further (never widen it past the profile).
    webSearch: !!connectionProfile.allowWebSearch && webSearch !== false,
    projectInfo: !!projectId,
    requestFullContext: !!requestFullContext,
    agentMode: !!agentModeEnabled,
    helpSearch: !!helpToolsEnabled,
    helpSettings: !!helpToolsEnabled,
    helpNavigate: !!helpToolsEnabled,
    wardrobeList: canDressThemselves !== false,
    wardrobeRead: canDressThemselves !== false,
    wardrobeWear: canDressThemselves !== false,
    wardrobeTakeOff: canDressThemselves !== false,
    wardrobeRollback: canDressThemselves !== false,
    wardrobeHistory: canDressThemselves !== false,
    wardrobeCreate: canCreateOutfits !== false,
    wardrobeUpdate: canCreateOutfits !== false,
    wardrobeArchive: canCreateOutfits !== false,
    ...inventoryToolFlags(canManageInventory),
    whisper: !!isMultiCharacter,
    docToolsMode: docToolsMode ?? 'off',
    pluginToolAllowlist,
    documentsOnlySearch: !!documentsOnlySearch,
    storeSearch: storeSearch !== false,
    askCarina: askCarinaEnabled,
    memoryEdit: canEditMemories === true,
    includeWorkspaceTools: includeWorkspaceTools !== false,
    excludeMemorySearch: !!excludeMemorySearch,
    sqlAccess: !!sqlAccess,
    researchKit: researchKit ?? 'off',
    customTools,
    // The editor rides on the same switch as the roster, not on the roster's
    // contents: an empty table is exactly when a first tool needs writing.
    editCustomTool: !!customToolContext,
    includePluginTools: toolConfigs !== null,
    toolConfigs: toolConfigs ?? undefined,
    onlyTools,
  })

  // Filter out disabled tools (individual IDs and group patterns). A stored
  // list may hold a tool's former name; it is read as today's.
  const disabledToolNames = currentToolNames(disabledTools)
  const hasDisabledTools = disabledToolNames.length > 0
  const hasDisabledGroups = disabledToolGroups.length > 0

  if (hasDisabledTools || hasDisabledGroups) {
    // Build a map of tool name -> source metadata for group filtering
    // We need to know which plugin/subgroup each tool came from
    const toolSourceMap = new Map<string, ToolSourceMetadata>()

    // Get hierarchy info from all plugins that support it. With no settings read
    // the slate holds no plugin tools, and no plugin is asked.
    const { toolRegistry: hierarchyRegistry } = await import('@/lib/plugins/tool-registry')
    const allPlugins = hierarchyRegistry.getAllPlugins()
    for (const plugin of allPlugins) {
      if (toolConfigs && typeof plugin.getToolHierarchy === 'function') {
        try {
          const pluginName = plugin.metadata.toolName
          // Its own saved settings, or its own defaults; never another plugin's
          const config = hierarchyRegistry.configFor(pluginName, toolConfigs)
          const hierarchy = await plugin.getToolHierarchy(config)

          for (const info of hierarchy) {
            toolSourceMap.set(info.toolId, {
              pluginName,
              subgroupId: info.subgroupId,
            })
          }
        } catch (err) {
          logger.warn('Failed to get tool hierarchy for filtering', {
            plugin: plugin.metadata.toolName,
            error: getErrorMessage(err),
          })
        }
      }
    }

    const originalCount = tools.length
    tools = tools.filter((tool: unknown) => {
      // Get tool name from the tool object (handle different formats)
      const toolObj = tool as { function?: { name?: string }; name?: string }
      const toolName = toolObj.function?.name || toolObj.name
      if (!toolName) return true // Keep tools without names

      // Get source metadata for this tool (may be empty for built-in tools)
      const sourceMetadata = toolSourceMap.get(toolName) || {}

      // Check if tool is disabled (handles both individual and group patterns)
      return !isToolDisabled(
        toolName,
        disabledToolNames,
        disabledToolGroups,
        sourceMetadata
      )
    })

  }

  if (toolConfigs) {
    try {
      const { toolRegistry } = await import('@/lib/plugins/tool-registry')
      pluginToolEffects = await toolRegistry.getToolEffects(toolConfigs)
    } catch (effectsError) {
      logger.warn('Failed to read plugin tool effects; plugin tools count as write', {
        userId,
        error: getErrorMessage(effectsError),
      })
    }
  }

  // The names the flags and switches left standing, before the ceiling.
  const standingNames = tools.map(toolNameOf).filter((name): name is string => !!name)

  if (effectCeiling) {
    tools = applyEffectCeilingToTools(tools, effectCeiling, { customToolEffects, pluginToolEffects })
  }

  // Cut the slate to the model's tool budget (`lib/tools/tool-budget.ts`).
  // Only schemas that will be sent cost anything: under a text protocol the
  // tools are described in the system prompt, which has a budget of its own.
  let withheldForBudget: string[] = []
  const sendsSchemas = resolveToolMode(modelSupportsNativeTools, connectionProfile.pseudoToolMode ?? undefined) === 'native'
  if (sendsSchemas && tools.length > 0) {
    const budgetTokens = options.toolBudgetTokens ?? getRecommendedContextAllocation(
      connectionProfile.provider,
      connectionProfile.modelName,
      connectionProfile,
    ).toolSchemas
    const fitted = fitToolsToBudget(tools, budgetTokens, connectionProfile.provider)
    if (fitted.withheld.length > 0) {
      logger.info('Tool slate cut to the model\'s tool budget', {
        userId,
        profileId: connectionProfile.id,
        provider: connectionProfile.provider,
        modelName: connectionProfile.modelName,
        budgetTokens,
        requestedTokens: fitted.requestedTokens,
        keptTokens: fitted.keptTokens,
        kept: fitted.kept.map(toolNameOf),
        withheld: fitted.withheld,
      })
      tools = fitted.kept
      withheldForBudget = fitted.withheld
    } else {
      logger.debug('Tool slate fits the model\'s tool budget', {
        profileId: connectionProfile.id,
        budgetTokens,
        requestedTokens: fitted.requestedTokens,
      })
    }
  }

  // A tool left out for room is not offered: the executor refuses a call to
  // it, as it would for a tool the seat never held.
  const withheld = new Set(withheldForBudget)
  const offer = offeredTools(standingNames.filter(name => !withheld.has(name)))
  logger.debug('Tool offer built', {
    userId,
    offered: offer.kind === 'offered' ? [...offer.names] : [],
    effectCeiling,
  })

  return { tools, modelSupportsNativeTools, useNativeWebSearch, customToolEffects, pluginToolEffects, offer, withheldForBudget }
}

/**
 * Stream a message from the LLM
 */
export async function* streamMessage(
  options: StreamOptions
): AsyncGenerator<{
  content?: string
  done?: boolean
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }
  cacheUsage?: { cacheCreationInputTokens?: number; cacheReadInputTokens?: number }
  rawProviderUsage?: Record<string, unknown> | null
  attachmentResults?: { sent: string[]; failed: { id: string; error: string }[] }
  rawResponse?: unknown
  thoughtSignature?: string
  reasoningContent?: string
  /**
   * The response's thinking blocks, opaque, on the final chunk (#548). Request-
   * local: a tool loop hands them back through `buildAssistantToolCallMessages`
   * on the next request and nothing stores, shows or logs them.
   */
  thinkingBlocks?: unknown[]
}> {
  const { messages, connectionProfile, apiKey, modelParams, tools, useNativeWebSearch, userId, messageId, chatId, characterId, stop, logType = 'CHAT_MESSAGE', toolChoice } = options

  const provider = await createLLMProvider(
    connectionProfile.provider,
    connectionProfile.baseUrl || undefined
  )

  // Cast messages to LLMMessage[] - the role type is constrained to valid values
  const builtMessages = messages.map(m => ({
    role: m.role as 'system' | 'user' | 'assistant' | 'tool',
    content: m.content,
    // Provenance is for the transport budget alone; a plugin never sees it.
    attachments: stripTransportTags(m.attachments),
    name: m.name,
    thoughtSignature: m.thoughtSignature,
    reasoningContent: m.reasoningContent,
    thinkingBlocks: m.thinkingBlocks,
    toolCallId: m.toolCallId,
    toolCalls: m.toolCalls,
    cacheControl: m.cacheControl,
  })) as LLMMessage[]

  // The door (#771): every request of every surface is measured here against
  // the window of the profile it is sent on. Tool results are shortened until
  // it fits; one that still does not fit is refused, and nothing is sent. A
  // window only the server knows is asked for before anything is refused on it.
  await learnContextWindow(connectionProfile.provider, connectionProfile.modelName, connectionProfile, currentTurnStopSignal() ?? currentRunStopSignal())
  let llmMessages: LLMMessage[]
  try {
    const fitted = fitRequestToWindow({
      messages: builtMessages,
      toolSchemaTokens: tools.length > 0 ? countToolSchemaTokens(tools, connectionProfile.provider) : 0,
      profile: connectionProfile,
    })
    llmMessages = fitted.messages
    if (fitted.shortenedResults > 0) {
      logger.warn('Shortened tool results so the request fits the model context window', {
        chatId,
        characterId,
        logType,
        provider: connectionProfile.provider,
        model: connectionProfile.modelName,
        shortenedResults: fitted.shortenedResults,
        estimatedInputTokens: fitted.fit.estimatedInputTokens,
        hardInputLimit: fitted.fit.hardInputLimit,
      })
    } else {
      logger.debug('Request measured at the door', {
        chatId,
        logType,
        model: connectionProfile.modelName,
        verdict: fitted.fit.verdict,
        estimatedInputTokens: fitted.fit.estimatedInputTokens,
        hardInputLimit: fitted.fit.hardInputLimit,
      })
    }
  } catch (error) {
    if (error instanceof ContextWindowExceededError) {
      logger.warn('Request does not fit the model context window; not sent', {
        chatId,
        characterId,
        logType,
        provider: connectionProfile.provider,
        model: connectionProfile.modelName,
        estimatedInputTokens: error.fit.estimatedInputTokens,
        toolSchemaTokens: error.fit.toolSchemaTokens,
        hardInputLimit: error.fit.hardInputLimit,
        modelContextLimit: error.fit.totalLimit,
      })
    }
    throw error
  }

  const turnsWithThinkingBlocks = llmMessages.filter(m => m.thinkingBlocks && m.thinkingBlocks.length > 0).length
  if (turnsWithThinkingBlocks > 0) {
    logger.debug('Request hands thinking blocks back on assistant tool-call turns', {
      chatId,
      provider: connectionProfile.provider,
      turnsWithThinkingBlocks,
    })
  }

  // Track timing and accumulated content
  const startTime = Date.now()
  let chunkCount = 0
  let totalContentLength = 0
  let accumulatedContent = ''
  let lastUsage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | undefined
  let lastCacheUsage: { cacheCreationInputTokens?: number; cacheReadInputTokens?: number } | undefined
  let lastRawProviderUsage: Record<string, unknown> | null = null

  const cacheKey = buildCharacterCacheKey(characterId)
  const sampling = resolveSamplingParams(modelParams)

  // One row per call, whatever becomes of it. A call that fails, stalls, is
  // stopped by the operator or is abandoned by its consumer was still asked,
  // and the Inspector is where the operator goes to see what was asked — so
  // the row is written on the terminal chunk when there is one, and from the
  // `finally` below when there is not.
  let logged = false
  const record = (outcome: {
    finishReason?: string | null
    error?: string
    toolCalls?: Array<{ name: string; arguments: Record<string, unknown> }>
  }) => {
    if (logged || !userId) return
    logged = true
    const durationMs = Date.now() - startTime
    const requestHashes = computeRequestPrefixHashes(llmMessages, tools.length > 0 ? tools : undefined)

    logLLMCall({
      userId,
      type: logType,
      messageId,
      chatId,
      characterId,
      provider: connectionProfile.provider,
      modelName: connectionProfile.modelName,
      connectionProfileId: connectionProfile.id,
      request: {
        messages: llmMessages.map(m => ({
          role: m.role,
          content: m.content,
          attachments: m.attachments,
        })),
        temperature: sampling.temperature,
        maxTokens: sampling.maxTokens,
        tools: tools.length > 0 ? tools : undefined,
      },
      response: {
        content: accumulatedContent,
        finishReason: outcome.finishReason ?? null,
        ...(outcome.error ? { error: outcome.error } : {}),
        ...(outcome.toolCalls ? { toolCalls: outcome.toolCalls } : {}),
      },
      usage: lastUsage,
      cacheUsage: lastCacheUsage,
      rawProviderUsage: lastRawProviderUsage,
      requestHashes,
      durationMs,
    }).catch(err => {
      logger.warn('Failed to log LLM call from streaming service', {
        userId,
        error: getErrorMessage(err),
      })
    })
  }

  let exhausted = false
  let failure: string | undefined
  // The operator's hard stop for the Salon stream this call belongs to — every
  // chat-message call site (primary, retries, failover, tool-loop
  // continuations, Carina inside the turn) inherits it from here. The lock
  // fires the same signal. Outside a Salon stream only the lock can stop it.
  const turnStop = currentTurnStopSignal()
  const runStop = currentRunStopSignal()
  try {
    // A provider that answers with headers and then goes silent would otherwise
    // hold this `for await` open forever — the SDK's own timeout stops at the
    // headers. The watchdog turns that into an ordinary throw, which the fallback
    // engine reads as `network` and routes to the understudy.
    for await (const chunk of withStallWatchdog(
      provider.streamMessage(
        {
          messages: llmMessages,
          model: connectionProfile.modelName,
          temperature: sampling.temperature,
          maxTokens: sampling.maxTokens,
          topP: sampling.topP,
          tools: tools.length > 0 ? tools : undefined,
          ...(toolChoice && tools.length > 0 ? { toolChoice } : {}),
          webSearchEnabled: useNativeWebSearch,
          profileParameters: modelParams,
          cacheKey,
          stop,
        },
        apiKey
      ),
      {
        provider: connectionProfile.provider,
        modelName: connectionProfile.modelName,
        logContext: { context: 'streaming.service', userId, chatId, characterId, messageId },
        abortSignal: turnStop ?? runStop,
      }
    )) {
      chunkCount++
      if (chunk.content) {
        // Normalize content that may be wrapped in content block format
        // e.g., [{'type': 'text', 'text': "actual content"}]
        const normalizedContent = normalizeContentBlockFormat(chunk.content)
        if (normalizedContent !== chunk.content) {
          chunk.content = normalizedContent
        }
        totalContentLength += chunk.content.length
        accumulatedContent += chunk.content
      }
      if (chunk.usage) {
        lastUsage = chunk.usage
      }
      if (chunk.cacheUsage) {
        lastCacheUsage = chunk.cacheUsage
      }
      // Snapshot the provider-shape `usage` object pre-normalization so future
      // plugin regressions (provider reports cached tokens but plugin never
      // reads the field) show up as `rawProviderUsage` populated while
      // `cacheUsage` is null. Each plugin populates this on its terminal chunk;
      // shape is provider-specific (OpenAI/Grok/Z.AI: `prompt_tokens_details`
      // or `input_tokens_details`; Anthropic: `cache_read_input_tokens`;
      // Google: `usageMetadata.cachedContentTokenCount`).
      if (chunk.rawProviderUsage && typeof chunk.rawProviderUsage === 'object') {
        lastRawProviderUsage = chunk.rawProviderUsage as Record<string, unknown>
      }
      if (chunk.done) {
        if (endedWithoutFinishReason(chunk.rawResponse, connectionProfile.provider)) {
          logger.warn('Provider gave no finish reason; the reply may be incomplete', {
            userId,
            chatId,
            messageId,
            logType,
            provider: connectionProfile.provider,
            model: connectionProfile.modelName,
            contentLength: totalContentLength,
          })
        }
        record({
          finishReason: extractFinishReason(chunk.rawResponse),
          // What the provider's parser made of a native tool request — an
          // empty list included — so the logs show whether the call worked
          // (observed tool reliability, `lib/llm/tool-reliability.ts`).
          ...(tools.length > 0
            ? { toolCalls: detectToolCalls(chunk.rawResponse, connectionProfile.provider).map(tc => ({ name: tc.name, arguments: tc.arguments })) }
            : {}),
        })
      }
      yield chunk
    }
    // A Salon turn knows its own stop and keeps what streamed. Any other caller
    // would take a reply cut short for a whole one, so it is told.
    if (!turnStop && runStop?.aborted) throw new RunStoppedError()
    exhausted = true
  } catch (error) {
    failure = getErrorMessage(error)
    throw error
  } finally {
    if (!logged) {
      logger.debug('Recording an LLM stream that ended without a terminal chunk', {
        chatId,
        messageId,
        logType,
        chunkCount,
        exhausted,
        failed: failure !== undefined,
      })
      record(
        failure !== undefined
          ? { error: failure }
          : exhausted
            ? {}
            : { error: 'The stream was closed before the provider finished' }
      )
    }
  }
}

/**
 * Send fallback processing info
 */
export function encodeFallbackInfo(
  encoder: TextEncoder,
  fallbackResults: FallbackResult[]
): Uint8Array {
  const fallbackInfo = fallbackResults.map((result) => ({
    filename: result.processingMetadata?.originalFilename || 'Unknown',
    type: result.type,
    usedImageDescriptionLLM: result.processingMetadata?.usedImageDescriptionLLM || false,
    error: result.error,
  }))

  return encodeFrame(encoder, { kind: 'fileProcessing', info: fallbackInfo })
}

/**
 * Encode a content chunk
 */
export function encodeContentChunk(encoder: TextEncoder, content: string): Uint8Array {
  return encodeFrame(encoder, { kind: 'content', text: content })
}

/**
 * Encode a live reasoning ("thinking") chunk for the client. The payload is the
 * CUMULATIVE reasoning text so far — the client replaces (not appends) its
 * buffer with each value. DISPLAY ONLY: the client decides whether to render it
 * based on the chat's thinking-visibility setting; it is never fed to a model.
 */
export function encodeReasoningChunk(encoder: TextEncoder, reasoning: string): Uint8Array {
  return encodeFrame(encoder, { kind: 'reasoning', text: reasoning })
}

/**
 * Hand out the next turn-monotonic sequence number, shared between reasoning
 * segments and tool-call anchors so same-offset items keep their true emission
 * order when the Salon interleaves them.
 */
export function nextTurnSeq(streaming: Pick<StreamingState, 'nextTurnSeq'>): number {
  const seq = streaming.nextTurnSeq ?? 0
  streaming.nextTurnSeq = seq + 1
  return seq
}

/**
 * Capture reasoning from a stream chunk and forward it live to the client.
 *
 * Providers emit `reasoningContent` CUMULATIVELY (the full thinking-so-far on
 * each reasoning-bearing chunk), so we last-wins it onto the streaming state
 * and push the cumulative value down to the client. DISPLAY ONLY — the captured
 * value is never re-fed to a model except the in-turn tool round-trip, which
 * reads `streaming.reasoningContent` directly (not over SSE).
 */
export function applyReasoningChunk(
  streaming: StreamingState,
  chunk: { reasoningContent?: string },
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
): void {
  if (!chunk.reasoningContent) return
  if (chunk.reasoningContent === streaming.reasoningContent) return
  const previous = streaming.reasoningContent ?? ''
  if (previous.length > 0 && !chunk.reasoningContent.startsWith(previous)) {
    // Not a continuation of the thinking so far: a new provider call has begun
    // (a tool-loop continuation, the force-final pass, a retry) and its
    // reasoning restarts from empty. Close the last call's run, then measure
    // the new call from its own start — the segment cursor belongs to a call,
    // not to the turn, or a later call's thinking is lost or cut mid-sentence.
    flushReasoningSegment(streaming)
    streaming.reasoningFlushedLen = 0
    logger.debug('[Reasoning] A new provider call began; segment cursor reset', {
      previousLength: previous.length,
      segments: streaming.reasoningSegments?.length ?? 0,
    })
  }
  streaming.reasoningContent = chunk.reasoningContent
  safeEnqueue(controller, encodeReasoningChunk(encoder, chunk.reasoningContent))
}

/**
 * Close the current reasoning run into a positioned {@link ReasoningSegment} if
 * any reasoning has accumulated since the last flush. Call this at every
 * reasoning→non-reasoning boundary: when prose resumes, immediately before a
 * tool-call batch is anchored, and on the terminal chunk. Snapshots the prose
 * offset (`streaming.fullResponse.length`) at the flush instant and stamps the
 * shared turn sequence so interleaved thinking/tool/thinking renders in order.
 *
 * Cumulative reasoning means the un-flushed buffer is
 * `reasoningContent.slice(reasoningFlushedLen)`. DISPLAY ONLY.
 */
export function flushReasoningSegment(streaming: StreamingState): void {
  const full = streaming.reasoningContent ?? ''
  const flushed = streaming.reasoningFlushedLen ?? 0
  if (full.length <= flushed) return
  const content = full.slice(flushed)
  // Advance the cursor regardless so we never re-flush this span.
  streaming.reasoningFlushedLen = full.length
  if (content.trim().length === 0) return
  if (!streaming.reasoningSegments) streaming.reasoningSegments = []
  const segment: ReasoningSegment = {
    anchorOffset: streaming.fullResponse.length,
    content,
    seq: nextTurnSeq(streaming),
  }
  streaming.reasoningSegments.push(segment)
}

/**
 * The payload of the done event: a `done` frame without its `kind`. `outcome`
 * defaults to `'finished'` — a done frame closed an ordinary turn unless it
 * says otherwise (see `DoneOutcome` in `lib/chat/stream-frames.ts`).
 */
export type DoneEventData = Omit<DoneFrame, 'kind' | 'outcome' | 'seat'> & { outcome?: DoneFrame['outcome'] }

/**
 * Encode the done event
 */
export function encodeDoneEvent(encoder: TextEncoder, { outcome = 'finished', ...data }: DoneEventData): Uint8Array {
  return encodeFrame(encoder, { kind: 'done', outcome, ...data })
}

/**
 * Encode the done event of a Salon turn that reached the provider: the usage,
 * attachment results and answering model come from the turn's streaming state,
 * so every way a turn closes reports them the same way.
 */
export function encodeTurnDoneEvent(
  encoder: TextEncoder,
  streaming: StreamingState,
  data: Omit<DoneEventData, 'usage' | 'cacheUsage' | 'attachmentResults' | 'provider' | 'modelName'>
): Uint8Array {
  return encodeDoneEvent(encoder, {
    usage: streaming.usage,
    cacheUsage: streaming.cacheUsage,
    attachmentResults: streaming.attachmentResults,
    provider: streaming.effectiveProfile.provider,
    modelName: streaming.effectiveProfile.modelName,
    ...data,
  })
}

/**
 * Extra fields an error frame may carry beside its message, type and details:
 * whether the user's message row (bug 241) and the staged tool results were
 * saved before the failure. See the `error` frame in `lib/chat/stream-frames.ts`.
 */
export type ErrorEventExtras = Pick<ErrorFrame, 'userMessagePersisted' | 'pendingToolResultsPersisted'>

/**
 * Encode an error event
 */
export function encodeErrorEvent(
  encoder: TextEncoder,
  error: string,
  errorType: string,
  details: string,
  extras?: ErrorEventExtras
): Uint8Array {
  return encodeFrame(encoder, { kind: 'error', message: error, errorType, details, ...extras })
}

/**
 * Encode a keep-alive/heartbeat ping
 * SSE comment lines (starting with :) are ignored by clients but keep the connection alive
 */
export function encodeKeepAlive(encoder: TextEncoder): Uint8Array {
  return encoder.encode(': keep-alive\n\n')
}

/**
 * Encode a status update event for UI feedback during response generation
 */
export function encodeStatusEvent(
  encoder: TextEncoder,
  status: ResponseStatus
): Uint8Array {
  return encodeFrame(encoder, { kind: 'status', status })
}

/** Emits one status line for the character whose turn is being built. */
export type TurnStatusEmitter = (stage: string, message: string) => void

/**
 * A status emitter bound to one turn's stream and (once it is known) its
 * responding character, so every line the Salon shows above the composer is
 * attributed the same way.
 */
export function createTurnStatusEmitter(
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  character?: { id: string; name: string }
): TurnStatusEmitter {
  return (stage, message) => {
    safeEnqueue(controller, encodeStatusEvent(encoder, {
      stage,
      message,
      ...(character ? { characterName: character.name, characterId: character.id } : {}),
    }))
  }
}

/**
 * Encode a Courier "pending external turn" event. The Salon uses this to
 * surface the placeholder bubble with a copy-out / paste-back affordance.
 */
export function encodePendingExternalTurnEvent(
  encoder: TextEncoder,
  data: { messageId: string; participantId: string; characterName: string }
): Uint8Array {
  return encodeFrame(encoder, { kind: 'pendingExternalTurn', ...data })
}

/**
 * Encode a turn start event (chained character about to respond)
 */
export function encodeTurnStartEvent(
  encoder: TextEncoder,
  data: { participantId: string; characterName: string; chainDepth: number }
): Uint8Array {
  return encodeFrame(encoder, { kind: 'turnStart', ...data })
}

/**
 * Encode a turn complete event (chained character finished responding)
 */
export function encodeTurnCompleteEvent(
  encoder: TextEncoder,
  data: { participantId: string; messageId: string; chainDepth: number; skipped?: boolean }
): Uint8Array {
  return encodeFrame(encoder, { kind: 'turnComplete', ...data })
}

/**
 * Encode a chain complete event (all chained turns done)
 */
export function encodeChainCompleteEvent(
  encoder: TextEncoder,
  data: Omit<ChainCompleteFrame, 'kind' | 'seat'>
): Uint8Array {
  return encodeFrame(encoder, { kind: 'chainComplete', ...data })
}

/**
 * Storyteller: the round's board as it stands (sent when a round opens).
 */
export function encodeStorytellerRoundEvent(encoder: TextEncoder, round: StorytellerRound): Uint8Array {
  return encodeFrame(encoder, { kind: 'storytellerRound', round })
}

/**
 * Storyteller: one seat's bid landed (or failed, or passed).
 */
export function encodeStorytellerBidEvent(
  encoder: TextEncoder,
  data: { roundId: string; bid: StorytellerBid }
): Uint8Array {
  return encodeFrame(encoder, { kind: 'storytellerBid', ...data })
}

/**
 * Storyteller: every bid is in (or the board timeout passed). The floor is the
 * operator's; the board waits for a selection. Followed by a `round_open`
 * chain-complete, which ends the send's stream.
 */
export function encodeRoundOpenEvent(encoder: TextEncoder, data: { roundId: string }): Uint8Array {
  return encodeFrame(encoder, { kind: 'roundOpen', ...data })
}

/**
 * Encode the moment the operator's raised hand is taken: this character is
 * the one being asked whether to yield. The Salon names them beside the
 * composer until the answer (`encodeHandAnsweredEvent`) arrives.
 */
export function encodeHandAskedEvent(
  encoder: TextEncoder,
  data: { participantId: string; characterName: string }
): Uint8Array {
  return encodeFrame(encoder, { kind: 'handAsked', ...data })
}

/**
 * Encode the answer to the operator's raised hand: the asked character either
 * yielded the floor or carried on. Either way the hand is down; the Salon
 * lowers its button and, on a decline, says who carried on.
 */
export function encodeHandAnsweredEvent(
  encoder: TextEncoder,
  data: { participantId: string; characterName: string; yielded: boolean }
): Uint8Array {
  return encodeFrame(encoder, { kind: 'handAnswered', ...data })
}

/**
 * Encode a Carina reference-answer event.
 *
 * Emitted the instant a Carina answer is persisted (the user's `@Name:`/`@Name?`
 * markup, a character's `@Name:` markup, or the `ask_carina` tool) so the Salon
 * can surface the answer bubble immediately rather than waiting for the post-turn
 * `fetchChat()` refresh. Carries the full posted message so the client can insert
 * it — and render it with the answerer's own avatar — without an extra round-trip.
 *
 * The client inserts optimistically and dedupes by `id`; the end-of-turn
 * `fetchChat()` replaces the array with the authoritative, pre-rendered copy
 * (same `id`), so there is no duplicate.
 *
 * `endedWithoutReason`: the answer may be missing its ending, and the client
 * says so (#1107).
 */
export function encodeCarinaAnswerEvent(
  encoder: TextEncoder,
  message: MessageEvent,
  endedWithoutReason: boolean
): Uint8Array {
  return encodeFrame(encoder, {
    kind: 'posted',
    what: 'carinaAnswer',
    message,
    endedWithoutReason: endedWithoutReason || undefined,
  })
}

/**
 * Encode a Host announcement event.
 *
 * Emitted the instant a Host announcement is persisted mid-turn — currently
 * the "nothing to add" turn-pass note — so the Salon can surface the Host
 * bubble immediately rather than waiting for the post-turn `fetchChat()`
 * refresh. Carries the full posted message; the client inserts optimistically
 * and dedupes by `id`, and the end-of-turn refresh replaces it with the
 * authoritative pre-rendered copy (same `id`), so there is no duplicate.
 */
export function encodeHostAnnouncementEvent(
  encoder: TextEncoder,
  message: MessageEvent
): Uint8Array {
  return encodeFrame(encoder, { kind: 'posted', what: 'hostAnnouncement', message })
}

/**
 * Encode a Pascal custom-tool outcome event.
 *
 * Emitted the instant Pascal's outcome is persisted mid-turn — a character
 * reached for a `run_custom` tool and the dice have fallen — so the Salon can
 * surface the outcome bubble immediately rather than waiting for the post-turn
 * `fetchChat()` refresh. Carries the full posted message (`pascalMeta` and all)
 * so the client can insert it without an extra round-trip.
 *
 * The client inserts optimistically and dedupes by `id`; the end-of-turn
 * `fetchChat()` replaces the array with the authoritative, pre-rendered copy
 * (same `id`), so there is no duplicate.
 */
export function encodePascalResultEvent(
  encoder: TextEncoder,
  message: MessageEvent
): Uint8Array {
  return encodeFrame(encoder, { kind: 'posted', what: 'pascalResult', message })
}

/**
 * Emitted once the answer-confirmation check resolves for a just-streamed
 * message. Carries the confirmation state for the badge, and — only when the
 * re-affirmation rewrote the reply — the replacement `content` so the client
 * can swap the optimistic bubble text in place. The visible swap is a
 * deliberate transparency feature, not a glitch to hide.
 */
export function encodeConfirmationResultEvent(
  encoder: TextEncoder,
  result: Omit<ConfirmationResultFrame, 'kind' | 'seat'>
): Uint8Array {
  return encodeFrame(encoder, { kind: 'confirmationResult', ...result })
}

/**
 * Write a frame to a stream, or drop it when the stream has closed. Returns
 * whether it was written.
 *
 * Every frame of a turn goes through here. A client that has gone away (a page
 * reload, a dropped connection) leaves a closed controller, on which a bare
 * `enqueue` throws; the turn must not take that for a failure of its own. It
 * runs to its end and saves everything. Only a stop ends it early
 * (`lib/chat/turn-control.ts`).
 */
export function safeEnqueue(
  controller: { enqueue: (data: Uint8Array) => void },
  data: Uint8Array
): boolean {
  try {
    controller.enqueue(data)
    return true
  } catch {
    // Not logged: this is every frame of a run whose client has gone. The
    // stream's own `cancel` says so once.
    return false
  }
}

/**
 * Safely close a stream controller
 */
export function safeClose(controller: ReadableStreamDefaultController<Uint8Array>): void {
  try {
    controller.close()
  } catch {
    // Already closed - ignore
  }
}

/**
 * Create streaming response result
 */
export function createStreamingResult(
  fullResponse: string,
  usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | null,
  cacheUsage: { cacheCreationInputTokens?: number; cacheReadInputTokens?: number } | null,
  attachmentResults: { sent: string[]; failed: { id: string; error: string }[] } | null,
  rawResponse: unknown,
  thoughtSignature?: string,
  reasoningContent?: string,
  reasoningSegments?: ReasoningSegment[]
): StreamingResult {
  return {
    fullResponse,
    usage,
    cacheUsage,
    attachmentResults,
    rawResponse,
    thoughtSignature,
    reasoningContent,
    reasoningSegments,
  }
}
