/**
 * Tool Execution Handler for Chat
 * Detects and executes LLM tool calls during message processing
 */

import { turnContainersOf, type WardrobeTurnContainers } from '@/lib/wardrobe/turn-containers';
import type { RouteAttempt } from '@/lib/schemas/chat.types';
import { logger } from '@/lib/logger'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { toolRegistry } from '@/lib/plugins/tool-registry'
import { loadSavedToolConfigs } from '@/lib/plugins/tool-configs'
import { getRepositories } from '@/lib/repositories/factory'
import { loadSpeakerNames, nameInForce } from '@/lib/chat/speaker-names'
import { currentTurnStopSignal } from '@/lib/chat/turn-control'
import { currentRunStopSignal } from '@/lib/process/stoppable-runs'
import type { ToolExecutionContext as PluginToolContext } from '@quilltap/plugin-sdk'
import type { MessageEvent } from '@/lib/schemas/types'
import {
  executeImageGenerationTool,
  type ImageToolExecutionContext,
} from '@/lib/tools';
import {
  executeWebSearchTool,
  formatWebSearchResults,
  type WebSearchToolContext,
} from '@/lib/tools/handlers/web-search-handler';
import {
  executeProjectInfoTool,
  formatProjectInfoResults,
  type ProjectInfoToolContext,
} from '@/lib/tools/handlers/project-info-handler';
import {
  executeRequestFullContextTool,
  formatRequestFullContextResults,
  type RequestFullContextToolContext,
} from '@/lib/tools/handlers/request-full-context-handler';
import {
  executeHelpSearchTool,
  formatHelpSearchResults,
  type HelpSearchToolContext,
} from '@/lib/tools/handlers/help-search-handler';
import {
  executeHelpSettingsTool,
  formatHelpSettingsResults,
  type HelpSettingsToolContext,
} from '@/lib/tools/handlers/help-settings-handler';
import {
  executeHelpNavigateTool,
  formatHelpNavigateResults,
  type HelpNavigateToolContext,
} from '@/lib/tools/handlers/help-navigate-handler';
import {
  executeRngTool,
  formatRngResults,
  type RngToolContext,
} from '@/lib/tools/handlers/rng-handler';
import {
  executeStateTool,
  formatStateResults,
  type StateToolContext,
} from '@/lib/tools/handlers/state-handler';
import {
  executeSelfInventoryTool,
  formatSelfInventoryResults,
  type SelfInventoryToolContext,
} from '@/lib/tools/handlers/self-inventory-handler';
import {
  executeSubmitFinalResponseTool,
  formatSubmitFinalResponseResults,
  type SubmitFinalResponseToolContext,
} from '@/lib/tools/handlers/submit-final-response-handler';
import {
  executeWhisperTool,
  formatWhisperResults,
  type WhisperToolContext,
} from '@/lib/tools/handlers/whisper-handler';
import {
  executeDocEditTool,
  formatDocEditResults,
  isDocEditTool,
  DOC_EDIT_TOOL_NAMES,
  type DocEditToolContext,
} from '@/lib/tools/handlers/doc-edit-handler';
import { WARDROBE_TOOL_TABLE } from '@/lib/tools/handlers/wardrobe-tool-table';
import { INVENTORY_TOOL_NAMES, INVENTORY_TOOL_TABLE } from '@/lib/tools/handlers/inventory-tool-table';
import {
  executeLogCreateEntryTool,
  executeLogGrepTool,
  executeLogReadTool,
  type LogToolContext,
} from '@/lib/tools/handlers/log-handler';
import {
  executeReadMemoryTool,
  executeEditMemoryTool,
} from '@/lib/tools/handlers/memory-edit-handler';
import {
  executeReadConversationTool,
  formatReadConversationResults,
  type ReadConversationToolContext,
} from '@/lib/tools/handlers/read-conversation-handler';
import {
  executeSearchScriptoriumTool,
  formatSearchScriptoriumResults,
  type SearchScriptoriumToolContext,
} from '@/lib/tools/handlers/search-scriptorium-handler';
import {
  executeRunSqlTool,
} from '@/lib/tools/handlers/run-sql-handler';
import {
  executeLookupCharacterTool,
  executeLookupMemoriesTool,
  executeLookupMessagesTool,
  executeReadMessagesTool,
  type BrahmaLookupResult,
} from '@/lib/tools/handlers/brahma-lookup-handler';
import { RESEARCH_KIT_HANDLERS } from '@/lib/tools/handlers/research-kit-handler';
import { researchKitResult } from '@/lib/research/result';
import { THEME_ASSIST_HANDLERS } from '@/lib/tools/handlers/theme-assist-handler';
import { THEME_ASSIST_TOOL_NAMES } from '@/lib/tools/theme-assist-tools';
import {
  executeUpsertAnnotationTool,
  formatUpsertAnnotationResults,
  type UpsertAnnotationToolContext,
} from '@/lib/tools/handlers/upsert-annotation-handler';
import {
  executeTerminalReadTool,
  executeTerminalListTool,
  formatTerminalReadResults,
  formatTerminalListResults,
  TerminalToolError,
  type TerminalToolError as TerminalToolErrorType,
} from '@/lib/tools/handlers/terminal-handler';
import type { TieredMountPool } from '@/lib/mount-index/tiered-mount-pool';
import {
  resolveToolPermit,
  type ToolEffect,
  type ToolEffectSpec,
  type ToolOffer,
  offerWithinCeiling,
} from '@/lib/tools/effects';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { asToolCall } from '@/lib/process/tool-call';
import { publicToolResult, toolFailureText } from '@/lib/tool-failure';

export interface ToolCallRequest {
  name: string;
  arguments: Record<string, unknown>;
  /** Provider-assigned call ID for correlating results to calls */
  callId?: string;
}

export interface ToolResult {
  toolName: string;
  success: boolean;
  result: unknown;
  error?: string;
  /** Human-readable error message with more details than the error code */
  message?: string;
  metadata?: {
    provider?: string;
    model?: string;
    /** For image generation, the expanded prompt with {{me}} etc. resolved */
    expandedPrompt?: string;
    /** For image generation, the Concierge's call sheet when a provider refused on the way */
    routeTrail?: RouteAttempt[];
    /** For image generation, how many of the call's pictures came back empty or could not be stored */
    failedPictures?: number;
  };
}

/**
 * Memory items that were loaded into the prompt for this turn. Populated by
 * the orchestrator from the built context so tools like `self_inventory` can
 * report the exact memory slate the LLM saw.
 */
export interface LoadedMemoriesContext {
  /** Semantic-search memories rendered under `## Relevant Memories`. */
  semantic?: Array<{ summary: string; importance: number; score: number; salience: number }>;
  /** Inter-character memories rendered under `## Memories About Other Characters`. */
  interCharacter?: Array<{ aboutCharacterName: string; summary: string; importance: number }>;
  /** Memory recap text injected on chat start or character join, if any. */
  recap?: string;
}

/**
 * Extended context for tool execution
 */
export interface ToolExecutionContext {
  chatId: string;
  userId: string;
  imageProfileId?: string;
  characterId?: string;
  /**
   * The calling character's vault mount — a fast path for tools that resolve
   * the tiered mount pool (`run_custom`). Purely an optimisation: `characterId`
   * is what the pool actually requires.
   */
  characterMountPointId?: string | null;
  /**
   * Every character participating in this chat, for tools whose scope includes
   * the peers' vaults (`run_custom`'s 'participant' tier).
   */
  characterIds?: string[];
  embeddingProfileId?: string;
  /** Participant ID of who is calling the tool (for {{me}} resolution in image prompts) */
  callingParticipantId?: string;
  /** Project ID for project_info tool */
  projectId?: string;
  /** Browser User-Agent from the originating request (scrubbed of Electron/Quilltap tokens) */
  browserUserAgent?: string;
  /** Memories loaded into this turn's prompt, for introspection tools. */
  loadedMemories?: LoadedMemoriesContext;
  /**
   * Character IDs whose wardrobe was modified during this turn. Wardrobe tool
   * handlers add to this Set instead of enqueuing Aurora announcements
   * immediately; the orchestrator drains it once at end-of-turn so a single
   * response with N wardrobe edits produces one announcement, not N. When
   * absent (legacy callers without orchestrator threading), handlers fall
   * back to immediate enqueue.
   */
  pendingWardrobeAnnouncements?: Set<string>;
  /**
   * The turn's outfit-history intents, created beside the announcement set by
   * `newWardrobeTurnContainers` and drained with it.
   */
  pendingWardrobeHistory?: WardrobeTurnContainers['pendingWardrobeHistory'];
  /**
   * The turn's pending Inventory changes, created beside the announcement set
   * by `newWardrobeTurnContainers` and drained by
   * `flushPendingInventoryAnnouncements` at turn end.
   */
  pendingInventoryAnnouncements?: WardrobeTurnContainers['pendingInventoryAnnouncements'];
  /**
   * Surface a Carina (`ask_carina`) answer to the Salon the instant it posts,
   * via the turn's live SSE stream. Set by the orchestrator (which holds the
   * stream controller); absent in the autonomous-room/forked-child path, where
   * there is no client stream and the post-turn refresh handles surfacing.
   * `endedWithoutReason`: the answer may be missing its ending (#1107).
   */
  emitCarinaAnswer?: (message: MessageEvent, endedWithoutReason: boolean) => void;
  /**
   * Surface Pascal's `run_custom` outcome to the Salon the instant it posts,
   * via the turn's live SSE stream. Set by the orchestrator (which holds the
   * stream controller); absent in the autonomous-room/forked-child path, where
   * there is no client stream and the post-turn refresh handles surfacing.
   */
  emitPascalResult?: (message: MessageEvent) => void;
  /**
   * Operator surface (the **Brahma Console**): a character-less, memory-free
   * direct line to the LLM. When true:
   *  - the `search` tool runs WITHOUT a character — memories are never searched,
   *    documents/knowledge reach every store that may be read, and conversations are
   *    searched operator-wide (all the user's chats);
   *  - the `doc_*` tools resolve against ALL the user's readable document stores
   *    (the operator "look everywhere" scope), since the console has no character
   *    vault of its own but is the operator's own surface.
   * Character tool handlers never set this, so their per-character sandbox is
   * unchanged.
   */
  operatorSurface?: boolean;
  /**
   * A pre-built accessible set — "what this chat could see" before the chat
   * exists — for a character-less tool loop (the Scenario Builder; built by
   * `resolveScenarioBuilderMountPool`). Copied onto the `search` and `doc_*`
   * contexts, where it replaces pool resolution. Mutually exclusive with
   * `operatorSurface`: the executor refuses a context that sets both.
   */
  mountPool?: TieredMountPool;
  /**
   * The highest effect a call may have this turn (a storyteller turn's bid
   * tier; an autonomous room without destructive-tool permission). A call
   * above it is not executed: it returns a tool result saying so, and the
   * model carries on. Unset everywhere else. This check is the guarantee —
   * `buildTools()`'s list filter only spares the model offers it can't use.
   */
  effectCeiling?: ToolEffect;
  /** Custom tool name → derived effect for the caller's roster, so `run_custom` can be ranked. */
  customToolEffects?: ReadonlyMap<string, ToolEffect>;
  /** Plugin / MCP tool name → declared effect. Missing tools count as `write`. */
  pluginToolEffects?: ReadonlyMap<string, ToolEffectSpec>;
  /**
   * What this seat was offered this turn: `buildTools()`'s `offer` for a
   * model-driven loop, `OPERATOR_TOOL_OFFER` for a run the operator started by
   * hand. The executor refuses a built-in, plugin or MCP tool name that is not
   * in it, and refuses every call when it is absent (`resolveToolPermit`).
   */
  toolOffer?: ToolOffer;
}

/** The tools the caller can use this turn: what a handler's message may name (`lib/tools/tool-hint.ts`). */
const usableOffer = (context: ToolExecutionContext) => offerWithinCeiling(context.toolOffer, context.effectCeiling, context);

/**
 * Execute a tool call with full context
 */
// The Brahma Console's lookup shortcuts, by tool name. Operator surface only.
const BRAHMA_LOOKUP_HANDLERS: Record<
  string,
  (input: unknown, context: { userId: string }) => Promise<BrahmaLookupResult>
> = {
  lookup_character: executeLookupCharacterTool,
  lookup_memories: executeLookupMemoriesTool,
  lookup_messages: executeLookupMessagesTool,
  read_messages: executeReadMessagesTool,
};
const BRAHMA_LOOKUP_TOOL_NAMES = Object.keys(BRAHMA_LOOKUP_HANDLERS);
// The research kit's new tools (find_documents, list_documents and the record
// lookups). Documents work under the operator surface or a mount pool; records
// need the operator surface (the permit and the handler both refuse elsewhere).
const RESEARCH_KIT_TOOL_NAMES_LOCAL = Object.keys(RESEARCH_KIT_HANDLERS);

// Built-in tool names that are handled directly by this module
// These should NOT be routed to the plugin registry.
// Doc-edit tools are sourced from DOC_EDIT_TOOL_NAMES (single source of truth).
const BUILT_IN_TOOLS = new Set<string>([
  'generate_image',
  'search_web',
  'project_info',
  'request_full_context',
  'help_search',
  'help_settings',
  'help_navigate',
  'rng',
  'state',
  // Pascal the Croupier — user-authored pseudo-tools
  'run_custom',
  'edit_custom_tool',
  'self_inventory',
  'submit_final_response',
  'whisper',
  // The log
  'log_create_entry',
  'log_grep',
  'log_read',
  // The Commonplace Book — a character's own memories (canEditMemories)
  'read_memory',
  'edit_memory',
  // Scriptorium tools
  'read_conversation',
  'upsert_annotation',
  'search',
  // Brahma Console — read-only SQL access + lookup shortcuts (operator surface only)
  'run_sql',
  ...BRAHMA_LOOKUP_TOOL_NAMES,
  ...RESEARCH_KIT_TOOL_NAMES_LOCAL,
  // Calliope — the theme draft's references and proposals (her surface only)
  ...THEME_ASSIST_TOOL_NAMES,
  // Wardrobe tools
  'wardrobe_list',
  'wardrobe_read',
  'wardrobe_create',
  'wardrobe_update',
  'wardrobe_archive',
  'wardrobe_wear',
  'wardrobe_take_off',
  'wardrobe_rollback',
  'wardrobe_history',
  // Inventory tools — the objects a character carries
  ...INVENTORY_TOOL_NAMES,
  // Document editing / management / UI tools — Scriptorium Phase 3.3+
  ...DOC_EDIT_TOOL_NAMES,
  // Terminal tools — Prospero Phase 2
  'terminal_read',
  'terminal_list',
  // Carina — inline answerer tool
  'ask_carina',
  // Post Office — inter-character mail
  'send_mail',
  'list_mail',
  'read_mail',
]);

/**
 * Run one tool call: the one door every surface goes through (the Salon's and
 * the help chat's loops, Carina, the consoles and one-shot runs through
 * `processToolCalls`; Run Tool directly). A failure leaves it with no place on
 * the server's disk in its text (`publicToolResult`), since what comes out is
 * sent to a model and saved in the transcript. In the job child each write of the
 * call is marked as its own (`asToolCall`), so that one the parent cannot make after
 * all is told to the chat.
 */
export async function executeToolCallWithContext(
  toolCall: ToolCallRequest,
  context: ToolExecutionContext
): Promise<ToolResult> {
  const result = await asToolCall(
    { tool: toolCall.name, callerId: context.callingParticipantId ?? null },
    () => runToolCall(toolCall, context),
  );
  return publicToolResult(result, toolCall.arguments);
}

/** The call itself: admitted, routed to its handler, and its result shaped. */
async function runToolCall(
  toolCall: ToolCallRequest,
  context: ToolExecutionContext
): Promise<ToolResult> {
  const { chatId, userId, imageProfileId, characterId, embeddingProfileId } = context;

  // A pre-built pool narrows; the operator surface widens. A context carrying
  // both is a caller bug — refuse rather than guess which one was meant.
  if (context.mountPool && context.operatorSurface) {
    logger.error('Tool context sets both mountPool and operatorSurface; refusing', {
      context: 'tool-executor',
      toolName: toolCall.name,
      chatId,
    });
    return {
      toolName: toolCall.name,
      success: false,
      result: null,
      error: 'Tool context is misconfigured (mountPool and operatorSurface are mutually exclusive).',
    };
  }

  // The tool permit — the one place a call is admitted: offered to this seat
  // this turn, on the right surface, and within the turn's effect ceiling.
  const permit = resolveToolPermit(toolCall.name, toolCall.arguments, {
    offer: context.toolOffer,
    effectCeiling: context.effectCeiling,
    operatorSurface: context.operatorSurface,
    customToolEffects: context.customToolEffects,
    pluginToolEffects: context.pluginToolEffects,
  });
  if (!permit.permitted) {
    const logFields = {
      context: 'tool-executor',
      toolName: toolCall.name,
      chatId,
      refusal: permit.refusal,
      effect: permit.effect,
      ceiling: context.effectCeiling,
      offer: context.toolOffer?.kind,
    };
    if (permit.refusal === 'no-offer') {
      logger.error('Tool call refused: the tool context carries no offer', logFields);
    } else {
      logger.info('Tool call refused by the tool permit', logFields);
    }
    return {
      toolName: toolCall.name,
      success: false,
      result: { formattedText: permit.message },
      error: permit.message,
    };
  }
  logger.debug('Tool call permitted', {
    context: 'tool-executor',
    toolName: toolCall.name,
    effect: permit.effect,
    ceiling: context.effectCeiling,
    offer: context.toolOffer?.kind,
  });

  try {
    // Check if this is a built-in tool - these are handled later in this function
    const isBuiltInTool = BUILT_IN_TOOLS.has(toolCall.name);

    // Check tool registry for plugin-provided tools (static or multi-tool)
    // Only route to plugins if this is NOT a built-in tool
    // hasPlugin checks if plugin with that name exists, getAllPlugins checks if any plugins exist
    const isStaticTool = !isBuiltInTool && toolRegistry.hasPlugin(toolCall.name);
    const isMultiToolPluginTool = !isBuiltInTool && !isStaticTool && toolRegistry.getAllPlugins().length > 0;

    if (isStaticTool || isMultiToolPluginTool) {
      // Every plugin's saved settings, keyed by registry key and found through
      // the plugin that owns each (#578). The registry hands each plugin it
      // consults only its own settings, or its own defaults.
      let savedConfigs: Map<string, Record<string, unknown>>;
      try {
        savedConfigs = await loadSavedToolConfigs();
      } catch (configError) {
        // No plugin is consulted, not even to find the tool's owner: it would
        // be handed its defaults as if nothing had been saved (#1080).
        logger.warn('Failed to load plugin tool configs; plugin tool call not run', {
          context: 'tool-executor',
          toolName: toolCall.name,
          chatId,
          error: getErrorMessage(configError),
        });
        return {
          toolName: toolCall.name,
          success: false,
          result: null,
          error: `The saved settings for plugin tools could not be read, so '${toolCall.name}' was not run. Try again.`,
        };
      }
      logger.debug('Plugin tool call: saved tool settings read', {
        context: 'tool-executor',
        toolName: toolCall.name,
        namedAfterPlugin: isStaticTool,
        configured: [...savedConfigs.keys()],
      });

      // Build context for plugin tool execution; the registry adds the owning
      // plugin's own configuration as `toolConfig`
      const pluginContext: Omit<PluginToolContext, 'toolConfig'> = {
        userId,
        chatId,
        projectId: context.projectId,
        characterId,
        callingParticipantId: context.callingParticipantId,
        browserUserAgent: context.browserUserAgent,
      };

      const stopSignal = currentTurnStopSignal() ?? currentRunStopSignal();
      const result = await toolRegistry.executeTool(
        toolCall.name,
        toolCall.arguments,
        pluginContext,
        savedConfigs,
        { stopSignal }
      );

      if (!result.success) {
        return {
          toolName: toolCall.name,
          success: false,
          result: null,
          error: result.error,
          metadata: result.metadata,
        };
      }

      // Format results for LLM. The formatter is async (it finds the owning
      // plugin first): without the await the model was handed a pending promise.
      const formattedResult = await toolRegistry.formatToolResults(toolCall.name, result, savedConfigs, { stopSignal });

      // Build result object - only spread if result.result is a plain object
      const resultData = {
        formattedText: formattedResult,
        ...(result.result && typeof result.result === 'object' && !Array.isArray(result.result)
          ? result.result as object
          : { rawResult: result.result }),
      };

      return {
        toolName: toolCall.name,
        success: true,
        result: resultData,
        error: undefined,
        metadata: result.metadata,
      };
    }

    // Handle image generation (built-in tool)
    if (toolCall.name === 'generate_image') {
      // If no image profile is configured, return error
      if (!imageProfileId) {
        return {
          toolName: 'generate_image',
          success: false,
          result: null,
          error: 'Image generation is not enabled for this chat',
        };
      }

      // Execute image generation tool
      // Pass callingParticipantId so {{me}} resolves to the character (who's calling the tool)
      const imageContext: ImageToolExecutionContext = {
        userId,
        profileId: imageProfileId,
        chatId,
        callingParticipantId: context.callingParticipantId,
      };

      const result = await executeImageGenerationTool(toolCall.arguments, imageContext);

      return {
        toolName: 'generate_image',
        success: result.success,
        result: result.success ? result.images : null,
        error: result.success ? undefined : result.error,
        message: result.success ? undefined : result.message,
        metadata: {
          provider: result.provider,
          model: result.model,
          expandedPrompt: result.expandedPrompt,
          routeTrail: result.routeTrail,
          failedPictures: result.failed,
        },
      };
    }


    // Handle web search
    if (toolCall.name === 'search_web') {
      // Execute web search tool
      // The chat and project take part in choosing the search provider
      // (resolveSearchProvider); a surface with neither uses the global choice.
      const webSearchContext: WebSearchToolContext = {
        userId,
        chatId,
        projectId: context.projectId ?? null,
      };

      const result = await executeWebSearchTool(toolCall.arguments, webSearchContext);

      // Format results for LLM consumption, with the formatter of the provider that ran
      const formattedResult = result.success && result.results
        ? formatWebSearchResults(result.results, result.providerName)
        : result.error || 'No search results found';

      return {
        toolName: 'search_web',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          results: result.results,
          totalFound: result.totalFound,
          query: result.query,
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle project info
    if (toolCall.name === 'project_info') {
      // If no project is configured, return error
      if (!context.projectId) {
        return {
          toolName: 'project_info',
          success: false,
          result: null,
          error: 'Project info requires a project context',
        };
      }

      // Execute project info tool
      const projectContext: ProjectInfoToolContext = {
        userId,
        projectId: context.projectId,
        embeddingProfileId,
      };

      const result = await executeProjectInfoTool(toolCall.arguments, projectContext);

      // Format results for LLM consumption
      const formattedResult = formatProjectInfoResults(result);

      return {
        toolName: 'project_info',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          action: result.action,
          data: result.data,
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle request_full_context (context compression bypass)
    if (toolCall.name === 'request_full_context') {
      // Execute request full context tool
      const requestContext: RequestFullContextToolContext = {
        chatId,
      };

      const result = await executeRequestFullContextTool(toolCall.arguments, requestContext);

      // Format results for LLM consumption
      const formattedResult = formatRequestFullContextResults(result);

      return {
        toolName: 'request_full_context',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
        } : null,
        error: result.success ? undefined : result.message,
      };
    }

    // Handle help_search (help documentation search)
    if (toolCall.name === 'help_search') {
      // Execute help search tool
      const helpContext: HelpSearchToolContext = {
        userId,
      };

      const result = await executeHelpSearchTool(toolCall.arguments, helpContext);

      // Format results for LLM consumption
      const formattedResult = result.success && result.results
        ? formatHelpSearchResults(result.results)
        : result.error || 'No help documentation found';

      return {
        toolName: 'help_search',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          results: result.results,
          totalFound: result.totalFound,
          query: result.query,
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle help_settings (settings reader for help characters)
    if (toolCall.name === 'help_settings') {
      const helpSettingsContext: HelpSettingsToolContext = {
        userId,
      };

      const result = await executeHelpSettingsTool(toolCall.arguments, helpSettingsContext);

      const formattedResult = result.success && result.data
        ? formatHelpSettingsResults(result)
        : result.error || 'Failed to read settings';

      return {
        toolName: 'help_settings',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          category: result.category,
          data: result.data,
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle help_navigate (navigate user's browser to a Quilltap page)
    if (toolCall.name === 'help_navigate') {
      const helpNavContext: HelpNavigateToolContext = {
        userId,
      };

      const result = await executeHelpNavigateTool(toolCall.arguments, helpNavContext);

      const formattedResult = result.success
        ? formatHelpNavigateResults(result)
        : result.error || 'Failed to navigate';

      return {
        toolName: 'help_navigate',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          navigationUrl: result.url,
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle rng (random number generator)
    if (toolCall.name === 'rng') {
      // Execute RNG tool
      const rngContext: RngToolContext = {
        userId,
        chatId,
      };

      const result = await executeRngTool(toolCall.arguments, rngContext);

      // Format results for LLM consumption
      const formattedResult = formatRngResults(result);

      return {
        toolName: 'rng',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          type: result.type,
          rollCount: result.rollCount,
          results: result.results,
          sum: result.sum,
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle run_custom (Pascal the Croupier — user-authored pseudo-tools)
    if (toolCall.name === 'run_custom') {
      const { executeRunCustomTool, formatRunCustomResults } = await import('@/lib/tools/handlers/run-custom-handler');

      // The handler posts Pascal's bubble itself — that message is the run's
      // single visible artifact, so the TOOL row this returns renders nothing
      // (see `delegatedDisplay` in saveToolMessages). The row still persists so
      // tool-call threading keeps its tool_call_id linkage intact.
      const out = await executeRunCustomTool(toolCall.arguments, {
        userId,
        chatId,
        characterId,
        characterMountPointId: context.characterMountPointId,
        projectId: context.projectId,
        callerParticipantId: context.callingParticipantId,
        onPosted: context.emitPascalResult,
        ...turnContainersOf(context),
      });

      return {
        toolName: 'run_custom',
        success: out.success,
        result: out.success ? {
          formattedText: formatRunCustomResults(out),
          tool: out.tool,
          value: out.value,
          state: out.state,
          whispered: out.whispered,
        } : null,
        error: out.success ? undefined : out.error,
      };
    }

    // Handle edit_custom_tool (Pascal the Croupier — save or validate a definition, or fetch the format)
    if (toolCall.name === 'edit_custom_tool') {
      const { executeEditCustomTool, formatEditCustomToolResults } = await import('@/lib/tools/handlers/edit-custom-tool-handler');

      // A definition is a document: it resolves and writes with the same
      // context, and so the same store access, as the doc_* tools.
      const out = await executeEditCustomTool(toolCall.arguments, {
        userId,
        chatId,
        projectId: context.projectId,
        characterId,
        operatorOverride: context.operatorSurface,
        mountPool: context.mountPool,
        offer: usableOffer(context),
      });

      return {
        toolName: 'edit_custom_tool',
        success: out.success,
        result: out.success ? {
          formattedText: formatEditCustomToolResults(out),
          action: out.action,
          path: out.path,
          uri: out.uri,
          name: out.name,
          schema: out.schema,
          examples: out.examples,
        } : null,
        error: out.success ? undefined : out.error,
      };
    }

    // Handle self_inventory (character introspection)
    if (toolCall.name === 'self_inventory') {
      if (!characterId) {
        return {
          toolName: 'self_inventory',
          success: false,
          result: null,
          error: 'self_inventory requires a character context',
        };
      }

      const selfInventoryContext: SelfInventoryToolContext = {
        userId,
        chatId,
        characterId,
        projectId: context.projectId,
        callingParticipantId: context.callingParticipantId,
        loadedMemories: context.loadedMemories,
      };

      const result = await executeSelfInventoryTool(toolCall.arguments, selfInventoryContext);
      const formattedResult = formatSelfInventoryResults(result);

      const structuredResult: Record<string, unknown> = {
        formattedText: formattedResult,
        quilltapVersion: result.quilltapVersion,
        characterId: result.characterId,
        characterName: result.characterName,
      };
      if (result.vault) structuredResult.vault = result.vault;
      if (result.vaultAccess) structuredResult.vaultAccess = result.vaultAccess;
      if (result.memory) structuredResult.memory = result.memory;
      if (result.loadedMemories) structuredResult.loadedMemories = result.loadedMemories;
      if (result.chats) structuredResult.chats = result.chats;
      if (result.prompt) structuredResult.prompt = result.prompt;
      if (result.lastTurn) structuredResult.lastTurn = result.lastTurn;
      if (result.quilltap) structuredResult.quilltap = result.quilltap;
      if (result.context) structuredResult.context = result.context;

      return {
        toolName: 'self_inventory',
        success: result.success,
        result: result.success ? structuredResult : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle state (persistent state management)
    if (toolCall.name === 'state') {
      // Execute state tool
      const stateContext: StateToolContext = {
        userId,
        chatId,
        projectId: context.projectId,
        characterId,
      };

      const result = await executeStateTool(toolCall.arguments, stateContext);

      // Format results for LLM consumption
      const formattedResult = formatStateResults(result);

      return {
        toolName: 'state',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          operation: result.operation,
          context: result.context,
          path: result.path,
          value: result.value,
          previousValue: result.previousValue,
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // The wardrobe_* tools: one table, one context. Every tool gets the
    // turn's containers, so none can be the one that drops them (bug 193),
    // and every change is recorded as the calling character's.
    const wardrobeTool = WARDROBE_TOOL_TABLE[toolCall.name];
    if (wardrobeTool) {
      const { success, result, error } = await wardrobeTool(toolCall.arguments, {
        userId,
        chatId,
        characterId: characterId || '',
        provenance: { source: 'character', ...(characterId ? { actorCharacterId: characterId } : {}) },
        ...turnContainersOf(context),
      });
      return { toolName: toolCall.name, success, result, error };
    }

    // The inventory_* tools: one table, one context, the calling character's
    // bag. The turn's pending Inventory announcements ride along so every
    // change in the turn collapses into one Pascal line.
    const inventoryTool = INVENTORY_TOOL_TABLE[toolCall.name];
    if (inventoryTool) {
      if (!characterId) {
        return { toolName: toolCall.name, success: false, result: null, error: 'The inventory tools need a character to act for.' };
      }
      const { success, result, error } = await inventoryTool(toolCall.arguments, {
        userId,
        chatId,
        characterId,
        ...(context.pendingInventoryAnnouncements ? { pendingInventoryAnnouncements: context.pendingInventoryAnnouncements } : {}),
      });
      return { toolName: toolCall.name, success, result, error };
    }

    // Handle the log tools. The answer is the handler's output itself, so the
    // model reads the entries as JSON.
    if (toolCall.name === 'log_create_entry' || toolCall.name === 'log_grep' || toolCall.name === 'log_read') {
      const logContext: LogToolContext = { userId, chatId, ...(characterId ? { characterId } : {}) };
      const execute =
        toolCall.name === 'log_create_entry'
          ? executeLogCreateEntryTool
          : toolCall.name === 'log_grep'
            ? executeLogGrepTool
            : executeLogReadTool;
      const { success, error, ...result } = await execute(toolCall.arguments, logContext);
      return {
        toolName: toolCall.name,
        success,
        result: success ? result : null,
        error: success ? undefined : error,
      };
    }

    // read_memory / edit_memory: the calling character's own memories. The
    // answer is the handler's output itself, so the model reads (and hands
    // back) the memory object as JSON.
    if (toolCall.name === 'read_memory' || toolCall.name === 'edit_memory') {
      if (!characterId) {
        return { toolName: toolCall.name, success: false, result: null, error: 'The memory tools need a character to act for.' };
      }
      const execute = toolCall.name === 'read_memory' ? executeReadMemoryTool : executeEditMemoryTool;
      const { success, error, ...result } = await execute(toolCall.arguments, { userId, characterId });
      return {
        toolName: toolCall.name,
        success,
        result: success ? result : null,
        error: success ? undefined : error,
      };
    }

    // Handle read_conversation (Scriptorium)
    if (toolCall.name === 'read_conversation') {
      const readContext: ReadConversationToolContext = {
        userId,
        chatId,
        characterId,
      };

      const result = await executeReadConversationTool(toolCall.arguments, readContext);
      const formattedResult = formatReadConversationResults(result);

      return {
        toolName: 'read_conversation',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          messageCount: result.messageCount,
          interchangeCount: result.interchangeCount,
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle upsert_annotation (Scriptorium)
    if (toolCall.name === 'upsert_annotation') {
      // A new note is signed with the name its seat goes by now: other
      // characters read it, so a disguised writer signs as the disguise.
      const seatId = context.callingParticipantId;
      const chat = seatId ? await getRepositories().chats.findById(chatId) : null;
      const names = chat ? await loadSpeakerNames(chat) : null;
      const seatName = names ? nameInForce(names, seatId) : undefined;

      const annotationContext: UpsertAnnotationToolContext = {
        userId,
        chatId,
        characterName: seatName ?? 'Unknown',
        ...(seatId && names && seatName ? { seat: { participantId: seatId, names } } : {}),
      };

      const result = await executeUpsertAnnotationTool(toolCall.arguments, annotationContext);
      const formattedResult = formatUpsertAnnotationResults(result);

      return {
        toolName: 'upsert_annotation',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          message_index: result.message_index,
          character_name: result.character_name,
          action: result.action,
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle search (Scriptorium unified search)
    if (toolCall.name === 'search') {
      // Character surfaces require a character (memories/conversations are
      // per-character). The operator surface (Brahma Console) is character-less:
      // it searches operator-wide and never touches memories.
      if (!characterId && !context.operatorSurface && !context.mountPool) {
        return {
          toolName: 'search',
          success: false,
          result: null,
          error: 'Search requires a character context',
        };
      }

      const searchContext: SearchScriptoriumToolContext = {
        userId,
        characterId,
        embeddingProfileId,
        projectId: context.projectId,
        operatorSurface: context.operatorSurface,
        mountPool: context.mountPool,
        chatId: context.chatId,
      };

      const result = await executeSearchScriptoriumTool(toolCall.arguments, searchContext);

      const formattedResult = result.success && result.results
        ? formatSearchScriptoriumResults(result.results, { query: result.query, windowCensus: result.windowCensus, unread: result.unread, embeddingsNotSetUp: result.embeddingsNotSetUp })
        : result.error || 'No results found';

      return {
        toolName: 'search',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          results: result.results,
          totalFound: result.totalFound,
          query: result.query,
          ...(result.windowCensus ? { windowCensus: result.windowCensus } : {}),
          ...(result.unread ? { unread: result.unread } : {}),
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle run_sql (Brahma Console — read-only SQL access). Offered only to
    // the console; the permit above refuses it off the operator surface.
    if (toolCall.name === 'run_sql') {
      const result = await executeRunSqlTool(toolCall.arguments, { userId });

      return {
        toolName: 'run_sql',
        success: result.success,
        result: result.success ? result : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle the Brahma lookup shortcuts. Same rule as run_sql: offered only to
    // the console, and the permit refuses them off the operator surface — they
    // read every character's memories and every conversation.
    const brahmaLookup = BRAHMA_LOOKUP_HANDLERS[toolCall.name]
    if (brahmaLookup) {
      const result = await brahmaLookup(toolCall.arguments, { userId });

      return {
        toolName: toolCall.name,
        success: result.success,
        result: result.success ? result : null,
        error: result.success ? undefined : result.error,
      };
    }

    // The research kit's tools (lib/research/). Text results travel as text.
    const researchKit = RESEARCH_KIT_HANDLERS[toolCall.name]
    if (researchKit) {
      const result = await researchKit(toolCall.arguments, {
        userId,
        chatId: context.chatId,
        operatorSurface: context.operatorSurface,
        mountPool: context.mountPool,
      });

      return {
        toolName: toolCall.name,
        success: result.success,
        result: result.success ? researchKitResult(result.text) : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Calliope's theme tools. Offered only on her surface; each handler also
    // refuses outside a Calliope conversation that names its draft.
    const themeAssist = THEME_ASSIST_HANDLERS[toolCall.name]
    if (themeAssist) {
      const result = await themeAssist(toolCall.arguments, { chatId, userId });

      return {
        toolName: toolCall.name,
        success: result.success,
        result: result.success
          ? { formattedText: result.formattedText, ...(result.proposal ? { proposal: result.proposal } : {}) }
          : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle submit_final_response (agent mode completion)
    if (toolCall.name === 'submit_final_response') {
      // Execute submit final response tool
      const submitContext: SubmitFinalResponseToolContext = {
        chatId,
      };

      const result = await executeSubmitFinalResponseTool(toolCall.arguments, submitContext);

      // Format results for LLM consumption
      const formattedResult = formatSubmitFinalResponseResults(result);

      return {
        toolName: 'submit_final_response',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          finalResponse: result.finalResponse,
          summary: result.summary,
          confidence: result.confidence,
        } : null,
        error: result.success ? undefined : result.message,
      };
    }

    // Handle whisper (private message in multi-character chats)
    if (toolCall.name === 'whisper') {
      if (!context.callingParticipantId) {
        return {
          toolName: 'whisper',
          success: false,
          result: null,
          error: 'Whisper requires a multi-character chat context',
        };
      }

      const whisperContext: WhisperToolContext = {
        userId,
        chatId,
        callingParticipantId: context.callingParticipantId,
      };

      const result = await executeWhisperTool(toolCall.arguments, whisperContext);
      const formattedResult = formatWhisperResults(result);

      return {
        toolName: 'whisper',
        success: result.success,
        result: result.success ? {
          formattedText: formattedResult,
          targetName: result.targetName,
          targetParticipantId: result.targetParticipantId,
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle document editing tools (Scriptorium Phase 3.3)
    if (isDocEditTool(toolCall.name)) {
      const docEditContext: DocEditToolContext = {
        userId,
        chatId,
        projectId: context.projectId,
        characterId,
        // Operator surface (Brahma Console): resolve against every store that may be read.
        operatorOverride: context.operatorSurface,
        mountPool: context.mountPool,
        offer: usableOffer(context),
      };

      const result = await executeDocEditTool(toolCall.name, toolCall.arguments, docEditContext);

      // show_image returns an array of image descriptors (mirroring
      // generate_image) so processToolCalls' generated-image collector
      // picks them up. Pass the array through unchanged rather than
      // spreading it into a Record like the rest of the doc-edit tools.
      if (toolCall.name === 'show_image') {
        return {
          toolName: toolCall.name,
          success: result.success,
          result: result.success ? (result.result ?? null) : null,
          error: result.success ? undefined : result.error,
        };
      }

      return {
        toolName: toolCall.name,
        success: result.success,
        result: result.success ? {
          formattedText: formatDocEditResults(toolCall.name, result),
          ...(result.result && typeof result.result === 'object' ? result.result as Record<string, unknown> : {}),
        } : null,
        error: result.success ? undefined : result.error,
      };
    }

    // Handle ask_carina (inline Carina answerer)
    if (toolCall.name === 'ask_carina') {
      const { executeAskCarinaTool } = await import('@/lib/tools/handlers/ask-carina-handler');
      const out = await executeAskCarinaTool(toolCall.arguments, {
        userId,
        chatId,
        callingParticipantId: context.callingParticipantId,
        emitCarinaAnswer: context.emitCarinaAnswer,
        // A tool loop started from this call inherits the turn's ceiling.
        effectCeiling: context.effectCeiling,
      });
      return {
        toolName: 'ask_carina',
        success: out.success,
        result: out.success ? { answer: out.answer, ...(out.note ? { note: out.note } : {}) } : null,
        error: out.success ? undefined : out.error,
      };
    }

    // Handle send_mail (Post Office — deliver a letter to another character)
    if (toolCall.name === 'send_mail') {
      const { executeSendMailTool, formatSendMailResults } = await import('@/lib/tools/handlers/send-mail-handler');
      const out = await executeSendMailTool(toolCall.arguments, {
        userId,
        chatId,
        characterId,
        callingParticipantId: context.callingParticipantId,
      });
      return {
        toolName: 'send_mail',
        success: out.success,
        result: { formattedText: formatSendMailResults(out), path: out.path },
        error: out.success ? undefined : out.error,
      };
    }

    // Handle list_mail (Post Office — list the caller's own mailbox)
    if (toolCall.name === 'list_mail') {
      const { executeListMailTool, formatListMailResults } = await import('@/lib/tools/handlers/list-mail-handler');
      const out = await executeListMailTool(toolCall.arguments, {
        userId,
        chatId,
        characterId,
      });
      return {
        toolName: 'list_mail',
        success: out.success,
        result: { formattedText: formatListMailResults(out), count: out.count },
        error: out.success ? undefined : out.error,
      };
    }

    // Handle read_mail (Post Office — read one letter from the caller's own mailbox)
    if (toolCall.name === 'read_mail') {
      const { executeReadMailTool, formatReadMailResults } = await import('@/lib/tools/handlers/read-mail-handler');
      const out = await executeReadMailTool(toolCall.arguments, {
        userId,
        chatId,
        characterId,
      });
      return {
        toolName: 'read_mail',
        success: out.success,
        result: { formattedText: formatReadMailResults(out), path: out.path },
        error: out.success ? undefined : out.error,
      };
    }

    // Handle terminal_read (read terminal scrollback)
    if (toolCall.name === 'terminal_read') {
      const terminalReadContext = {
        userId,
        chatId,
        config: {},
      };

      try {
        // Import validators at the point of use to avoid circular imports
        const { validateTerminalReadInput } = await import('@/lib/tools/terminal-read-tool');

        const parsedTerminalRead = validateTerminalReadInput(toolCall.arguments);
        if (!parsedTerminalRead) {
          return {
            toolName: 'terminal_read',
            success: false,
            result: null,
            error: 'Invalid arguments for terminal_read: sessionId is required',
          };
        }

        const result = await executeTerminalReadTool(parsedTerminalRead, terminalReadContext);
        const formattedResult = formatTerminalReadResults(result);

        return {
          toolName: 'terminal_read',
          success: true,
          result: {
            formattedText: formattedResult,
            sessionId: result.sessionId,
            shell: result.shell,
            cwd: result.cwd,
            status: result.status,
            exitCode: result.exitCode,
            lines: result.lines,
            totalLines: result.totalLines,
            startLine: result.startLine,
            endLine: result.endLine,
            truncated: result.truncated,
            scrollback: result.scrollback,
            ...(result.rawScrollback !== undefined ? { rawScrollback: result.rawScrollback } : {}),
          },
          error: undefined,
        };
      } catch (err) {
        const errorMsg = toolFailureText(err, 'terminal_read', 'Unknown error reading terminal');
        return {
          toolName: 'terminal_read',
          success: false,
          result: null,
          error: errorMsg,
        };
      }
    }

    // Handle terminal_list (list terminal sessions)
    if (toolCall.name === 'terminal_list') {
      const terminalListContext = {
        userId,
        chatId,
        config: {},
      };

      try {
        // Import validator at the point of use to avoid circular imports
        const { validateTerminalListInput } = await import('@/lib/tools/terminal-list-tool');

        const parsedTerminalList = validateTerminalListInput(toolCall.arguments);
        if (!parsedTerminalList) {
          return {
            toolName: 'terminal_list',
            success: false,
            result: null,
            error: 'Invalid arguments for terminal_list',
          };
        }

        const result = await executeTerminalListTool(parsedTerminalList, terminalListContext);
        const formattedResult = formatTerminalListResults(result);

        return {
          toolName: 'terminal_list',
          success: true,
          result: {
            formattedText: formattedResult,
            sessions: result.sessions,
          },
          error: undefined,
        };
      } catch (err) {
        const errorMsg = toolFailureText(err, 'terminal_list', 'Unknown error listing terminals');
        return {
          toolName: 'terminal_list',
          success: false,
          result: null,
          error: errorMsg,
        };
      }
    }

    // Unknown tool
    return {
      toolName: toolCall.name,
      success: false,
      result: null,
      error: `Unknown tool: ${toolCall.name}`,
    };
  } catch (error) {
    return {
      toolName: toolCall.name,
      success: false,
      result: null,
      error: toolFailureText(error, toolCall.name),
    };
  }
}

/**
 * Detect tool calls in LLM response
 * Delegates to the provider plugin's parseToolCalls method
 */
export function detectToolCalls(
  response: unknown,
  provider: string
): ToolCallRequest[] {
  try {
    const plugin = providerRegistry.getProvider(provider)
    if (plugin?.text?.tools?.parseToolCalls) {
      return plugin.text.tools.parseToolCalls(response)
    }

    logger.warn('No provider plugin found for tool call parsing', { context: 'tool-executor', provider })
    return []
  } catch (error) {
    logger.error('Error detecting tool calls', { context: 'tool-executor', provider }, toError(error));
    return [];
  }
}
