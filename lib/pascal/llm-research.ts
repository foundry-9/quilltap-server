/**
 * The researched consult — a custom tool's `llm` block answered by a
 * read-only research loop instead of one question to the utility model.
 *
 * A definition whose `llm` block declares `research` wants an answer that
 * *knows things*: an archive terminal, a ship's computer, a records clerk. The
 * invoker (`./llm-consult`) dispatches such a consult here. One run is one
 * request → tool loop → one answer: the loop is shown the conversation the
 * tool was run from, looks through the stores for what is already
 * established, and writes the reply the author's prompt asks for.
 *
 * ## What decides what
 *
 * - **Reach is a research scope and nothing else.** `"instance"` is the
 *   operator surface (every store, the record lookups, read-only SQL);
 *   `"chat"` is a mount pool holding what the seat's own document tools could
 *   already read. Both go through `resolveResearchScope` — nothing else
 *   decides where the researcher may look.
 * - **The researcher reads and never writes.** The slate is built read-only
 *   and the loop runs under an effect ceiling of `read`, whatever the asking
 *   turn's ceiling is. No custom-tool roster is passed, so it cannot run
 *   another tool, and it cannot ask Carina.
 * - **The model is Brahma's inline profile**, with the Concierge's reroute for
 *   an Unmoderated chat — the same reroute a chat turn takes, applied before
 *   the slate is built so the stand-in gets tools in its own dialect.
 * - **Time is bounded twice:** a turn cap, and a wall clock enforced through
 *   the loop's own abort signal so the loop actually stops.
 * - **Failure is still an outcome.** Everything that goes wrong becomes
 *   `{ ok: false, reason }`; the execution core swaps in the author's
 *   `errorMessage`. Nothing thrown here reaches the fiction.
 *
 * - **The work is shown while it happens.** The loop runs as an agent run
 *   (`lib/agent-runs/registry.ts`) scoped to the chat the tool was run from —
 *   or to the Workbench for a bench trial — so its lookups and reasoning can
 *   be read wherever the run was started.
 *
 * Job-child safe: the loop only reads, its LLM log rows are sent to the parent
 * as they are made (`SPECIAL_WRITES`), and its agent run is mirrored there.
 *
 * Design of record: docs/developer/features/complete/pascal-researched-consult.md.
 *
 * @module lib/pascal/llm-research
 */

import { randomUUID } from 'node:crypto';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import type { ToolExecutionContext } from '@/lib/chat/tool-executor';
import { currentTurnKeepAlive, currentTurnStopSignal } from '@/lib/chat/turn-control';
import { chatIsOpaqueAnywhere } from '@/lib/chat/context/opaque-anywhere';
import { loadSpeakerNames } from '@/lib/chat/speaker-names';
import { resolveTieredMountPool, type TieredMountPool } from '@/lib/mount-index/tiered-mount-pool';
import { resolveCastPool } from '@/lib/mount-index/reach';
import { resolveResearchScope, storesInScope } from '@/lib/research/scope';
import { isParticipantPresent, type ChatMetadata } from '@/lib/schemas/chat.types';
import type { ConnectionProfile } from '@/lib/schemas/types';
import { buildTools } from '@/lib/services/chat-message/streaming.service';
import { researchOnlyTextBlockToolOptions } from '@/lib/services/chat-message/text-block-tool-options';
import { buildOneShotToolInstructions, runOneShotToolLoop } from '@/lib/services/agent-loop/one-shot-loop';
import { describeProfileApiKeyFailure, resolveConnectionProfileApiKey } from '@/lib/services/api-key.service';
import {
  resolveBrahmaConnectionProfileForProject,
  resolveInlineBrahmaConnectionProfile,
} from '@/lib/services/brahma-console/inline-profile';
import { resolveBrahmaMaxAgentTurns } from '@/lib/services/brahma-console/turn-budget';
import { BRAHMA_SQL_PROMPT } from '@/lib/brahma-console/brahma-sql-prompt';
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override';
import { resolveProviderForDangerousContent } from '@/lib/services/dangerous-content/provider-routing.service';
import { resolveConciergeSettings } from '@/lib/concierge/resolver';
import {
  actingCharacterIsOpaqueToVaults,
  collectPeerCharacterIdsForReads,
} from '@/lib/tools/handlers/doc-edit/shared';
import { newWardrobeTurnContainers } from '@/lib/wardrobe/turn-containers';
import { openAgentRun } from '@/lib/agent-runs/registry';
import { WORKBENCH_AGENT_RUN_SCOPE } from '@/lib/agent-runs/types';
import { MAX_LLM_OUTPUT_LENGTH, type LlmResearchReach } from './custom-tool.types';
import type { LlmInvokeOptions, LlmInvokeResult } from './custom-tools';
import type { CustomToolConsultContext } from './llm-consult';
import { buildCustomToolResearchSystemPrompt, buildCustomToolResearchUserMessage } from './research-prompt';
import { buildResearchTranscript } from './research-transcript';
import { getInstanceSettings } from '@/lib/instance-settings';

const CONTEXT = 'pascal.llm-research';

/**
 * Most model calls one researched consult may make. The console's own budget
 * can be far higher than a live turn should wait for, so the smaller of the
 * two applies. A starting point, to tune.
 */
export const RESEARCH_CONSULT_MAX_TURNS = 12;

/** Wall clock for one researched consult. A starting point, to tune. */
export const RESEARCH_CONSULT_TIMEOUT_MS = 300_000;

/** How long after the abort fires the loop is given to notice it before the consult returns without it. */
const ABORT_GRACE_MS = 5_000;

/** How often a waiting turn pings its stream so proxies keep it open. */
const KEEP_ALIVE_MS = 15_000;

type Repos = ReturnType<typeof getRepositories>;

/**
 * Why a researched consult with `"instance"` reach did not run: only a run the
 * operator started may read the whole instance.
 */
export const INSTANCE_REACH_OPERATOR_ONLY =
  'this tool researches the whole instance, which only a run you start yourself (Run Tool, the tool popup or the bench) may do; a run started by a character or a trigger phrase can use "chat" reach instead';

/** Where a researched consult may look, as the tool context states it. */
export type ConsultReach =
  | { ok: true; operatorSurface: true }
  | { ok: true; mountPool: TieredMountPool }
  | { ok: false; reason: string };

/**
 * Turn a declared reach into what the tool context carries.
 *
 * `"instance"` is the operator surface, and never a pool. `"chat"` is a pool,
 * and never the operator surface: what the rolling character's own document
 * tools could already read, built the way the document path resolver builds
 * it — the character's vault, the other present characters' vaults where the
 * chat allows cross-character reads, the character's group stores, the
 * project's stores if the character is on its roster, and Quilltap General.
 *
 * A character without system transparency reads no peer vault through their
 * own tools, and only the part of their own vault outside its core. A pool
 * cannot carry that second rule, so their own vault is left out with the
 * peers': the pool never holds more than the seat could have read.
 *
 * A run nobody made uses the cast's reach (`resolveCastPool`).
 */
export async function resolveConsultReach(
  reach: LlmResearchReach,
  context: Pick<CustomToolConsultContext, 'userId' | 'characterId' | 'invokedBy'>,
  chat: Pick<ChatMetadata, 'id' | 'projectId' | 'participants'> | null
): Promise<ConsultReach> {
  if (reach === 'instance') {
    // The whole instance is the operator's surface, so only a run the operator
    // started (their Run Tool, the custom-tool popup, the bench) takes it. A
    // run a model or a trigger phrase started never does, whoever wrote the
    // definition: characters can write to every store a tool is found in.
    if (context.invokedBy !== 'user') {
      logger.debug('Custom tool research: instance reach refused for a run the operator did not start', {
        context: CONTEXT,
        chatId: chat?.id ?? null,
        invokedBy: context.invokedBy ?? null,
      });
      return { ok: false, reason: INSTANCE_REACH_OPERATOR_ONLY };
    }
    return { ok: true, operatorSurface: true };
  }

  const { userId } = context;
  const characterId = context.characterId ?? null;
  const projectId = chat?.projectId ?? null;

  if (characterId) {
    const docContext = {
      chatId: chat?.id ?? '',
      userId,
      characterId,
      ...(projectId ? { projectId } : {}),
    };
    const opaque = await actingCharacterIsOpaqueToVaults(docContext);
    const peers = opaque || !chat ? [] : await collectPeerCharacterIdsForReads(docContext);
    const pool = await resolveTieredMountPool(
      { characterId, characterIds: peers.length > 0 ? peers : undefined, projectId },
      { includeParticipants: !opaque, roster: 'gated', outOfSight: 'keep' }
    );
    logger.debug('Custom tool research: chat reach resolved from the rolling character', {
      context: CONTEXT,
      chatId: chat?.id ?? null,
      characterId,
      opaque,
      peers: peers.length,
      unread: pool.unread,
    });
    return { ok: true, mountPool: opaque ? { ...pool, characterMountPointId: null } : pool };
  }

  if (!chat) {
    return {
      ok: false,
      reason: 'this tool researches the stores of the chat it is run from, and there is no chat or character here to take the reach from',
    };
  }

  const characterIds = [
    ...new Set(
      chat.participants.filter((p) => p.characterId && isParticipantPresent(p.status)).map((p) => p.characterId as string)
    ),
  ];
  const pool = await resolveCastPool({ userId, projectId, characterIds });
  logger.debug('Custom tool research: chat reach resolved from the cast (nobody in particular made the run)', {
    context: CONTEXT,
    chatId: chat.id,
    cast: characterIds.length,
    unread: pool.unread,
  });
  return { ok: true, mountPool: pool };
}

/** The profile and key a researched consult calls, after the Concierge has had its say. */
async function resolveResearchModel(
  repos: Repos,
  userId: string,
  chat: ChatMetadata | null
): Promise<
  | { ok: true; connectionProfile: ConnectionProfile; apiKey: string; rerouted: boolean }
  | { ok: false; reason: string }
> {
  // Brahma's inline profile: the project's override, the global inline
  // setting, then the default profile. The Workbench has no chat and no project.
  const profile = chat
    ? await resolveInlineBrahmaConnectionProfile(repos, chat.id)
    : await resolveBrahmaConnectionProfileForProject(repos, null, { surface: 'custom-tool-research' });
  if (!profile) return { ok: false, reason: 'no connection profile is available for a researched consult' };

  const key = await resolveConnectionProfileApiKey(repos, profile);
  if (!key.ok) return { ok: false, reason: describeProfileApiKeyFailure(key.reason) };

  // The same reroute a chat turn takes in an Unmoderated chat. A plain consult
  // already reroutes there; a researched one must not be the exception.
  if (chat && shouldUseUncensoredRoute(chat) && !profile.isDangerousCompatible) {
    const chatSettings = await getInstanceSettings({ require: ['conciergeSettings'] });
    const conciergePolicy = resolveConciergeSettings(chatSettings, chat);
    if (conciergePolicy.routeDirect) {
      const route = await resolveProviderForDangerousContent(profile, key.apiKey, conciergePolicy, userId);
      if (route.rerouted) {
        return { ok: true, connectionProfile: route.connectionProfile, apiKey: route.apiKey, rerouted: true };
      }
      logger.debug('Custom tool research: Unmoderated chat not rerouted', {
        context: CONTEXT,
        chatId: chat.id,
        reason: route.reason,
      });
    }
  }
  return { ok: true, connectionProfile: profile, apiKey: key.apiKey, rerouted: false };
}

/**
 * The seat whose view of the conversation the researcher reads: the seat that
 * ran the tool, or — for an operator's run made *as* a character, which names
 * no seat of its own — that character's present seat in the chat. Null when
 * nobody in particular ran it; the view is then the room's.
 */
export function consultViewSeat(
  context: Pick<CustomToolConsultContext, 'callerParticipantId' | 'characterId'>,
  chat: Pick<ChatMetadata, 'participants'> | null
): string | null {
  if (context.callerParticipantId) return context.callerParticipantId;
  if (!chat || !context.characterId) return null;
  const seat = chat.participants.find(
    (p) => p.characterId === context.characterId && isParticipantPresent(p.status)
  );
  return seat?.id ?? null;
}

/** The conversation the researcher is shown, or '' when there is none to show. */
async function readConversation(
  repos: Repos,
  chat: ChatMetadata | null,
  callerParticipantId: string | null
): Promise<string> {
  if (!chat) return '';
  try {
    const events = await repos.chats.getMessages(chat.id);
    const speakerNames = await loadSpeakerNames(chat);

    // characterId → name and transparency, raw reads: a broken vault costs a
    // label and reads as opaque, never a throw.
    const characterNamesById = new Map<string, string>();
    const transparency = new Map<string, { systemTransparency?: boolean | null }>();
    for (const characterId of new Set(chat.participants.map((p) => p.characterId).filter((id): id is string => !!id))) {
      try {
        const character = await repos.characters.findByIdRaw(characterId);
        if (!character) continue;
        if (character.name) characterNamesById.set(characterId, character.name);
        transparency.set(characterId, { systemTransparency: character.systemTransparency });
      } catch {
        // Unread → unnamed and opaque.
      }
    }
    const opaqueAnywhere = chatIsOpaqueAnywhere(chat.participants, (id) => transparency.get(id));

    const view = buildResearchTranscript({
      chat,
      events,
      callerParticipantId,
      opaqueAnywhere,
      speakerNames,
      characterNamesById,
    });
    logger.debug('Custom tool research: conversation window', {
      context: CONTEXT,
      chatId: chat.id,
      messagesKept: view.messagesKept,
      messagesVisible: view.messagesVisible,
      chars: view.text.length,
      seatFiltered: view.seatFiltered,
      staffLeftOut: view.staffLeftOut,
      opaqueAnywhere,
    });
    return view.text;
  } catch (error) {
    // The research still has the request and the stores to go on.
    logger.warn('Custom tool research: the conversation could not be read; researching without it', {
      context: CONTEXT,
      chatId: chat.id,
      error: getErrorMessage(error),
    });
    return '';
  }
}

/**
 * Answer one consult by research. Returns the invoker's result shape; never
 * throws for anything the loop or a provider does (the invoker catches the rest).
 */
export async function researchConsult(
  context: CustomToolConsultContext,
  prompt: string,
  options: LlmInvokeOptions & { research: LlmResearchReach }
): Promise<LlmInvokeResult> {
  const { userId } = context;
  const reach = options.research;
  const instance = reach === 'instance';
  const maxOutputChars = options.maxOutputChars ?? MAX_LLM_OUTPUT_LENGTH;
  const repos = getRepositories();
  const startedAt = Date.now();

  const chat = context.chatId ? await repos.chats.findById(context.chatId) : null;
  if (context.chatId && !chat) return { ok: false, reason: 'the chat this tool was run from could not be read' };
  // Tools need a chat id for scoping. A bench run has no chat, so its tools get
  // a made-up one, as on the other chat-less loop surfaces; its model calls are
  // logged and accounted to no chat.
  const toolScopeId = chat?.id ?? randomUUID();

  // Reach → scope. `resolveResearchScope` is the one door; a context it
  // refuses is a failed consult, not a wider search.
  const consultReach = await resolveConsultReach(reach, context, chat);
  if (!consultReach.ok) return { ok: false, reason: consultReach.reason };
  const scope = resolveResearchScope({ userId, ...consultReach });
  if (!scope.ok) return { ok: false, reason: scope.error };
  // For the log alone: stores that cannot be read do not decide the consult.
  // The research tools say so themselves, and the conversation can still answer.
  const unreadStores: string[] = [];
  let stores: number | null = null;
  let storesError: string | undefined;
  try {
    stores = (await storesInScope(scope.scope, unreadStores)).length;
  } catch (error) {
    storesError = getErrorMessage(error);
  }
  logger.debug('Custom tool research: scope resolved', {
    context: CONTEXT,
    chatId: chat?.id ?? null,
    tool: context.tool?.name ?? null,
    reach,
    scope: scope.scope.kind,
    stores,
    unreadStores,
    ...(storesError ? { storesError } : {}),
  });

  const model = await resolveResearchModel(repos, userId, chat);
  if (!model.ok) return { ok: false, reason: model.reason };
  const { connectionProfile, apiKey } = model;
  logger.debug('Custom tool research: model chosen', {
    context: CONTEXT,
    chatId: chat?.id ?? null,
    profileId: connectionProfile.id,
    provider: connectionProfile.provider,
    model: connectionProfile.modelName,
    conciergeRerouted: model.rerouted,
  });

  const maxAgentTurns = Math.min(await resolveBrahmaMaxAgentTurns(), RESEARCH_CONSULT_MAX_TURNS);

  // The slate: read-only documents and the kit, and for the whole instance the
  // record lookups and read-only SQL. No wardrobe, inventory, Carina,
  // workspace, memory search, web search or plugin tools; no custom-tool
  // roster, so `run_custom` is never built.
  const built = await buildTools({
    connectionProfile,
    userId,
    agentModeEnabled: true,
    canDressThemselves: false,
    canCreateOutfits: false,
    canManageInventory: false,
    docToolsMode: 'read',
    askCarinaEnabled: false,
    includeWorkspaceTools: false,
    excludeMemorySearch: true,
    documentsOnlySearch: !instance,
    sqlAccess: instance,
    researchKit: instance ? 'full' : 'documents',
    webSearch: false,
    pluginToolAllowlist: [],
    effectCeiling: 'read',
  });

  const toolInstructions = buildOneShotToolInstructions({
    connectionProfile,
    built,
    agentKind: 'drafting',
    maxAgentTurns,
    textBlockOptions: researchOnlyTextBlockToolOptions({
      search: true,
      webSearch: false,
      researchKit: instance ? 'full' : 'documents',
    }),
  });

  const systemPrompt = buildCustomToolResearchSystemPrompt({
    reach,
    maxOutputChars,
    sqlPrompt: instance ? BRAHMA_SQL_PROMPT : null,
    toolInstructions,
  });
  const transcript = await readConversation(repos, chat, consultViewSeat(context, chat));
  const askedBy = context.characterId ? await characterNameOf(repos, context.characterId) : null;
  const toolName = context.tool?.name ?? 'custom tool';
  const userMessage = buildCustomToolResearchUserMessage({
    chatTitle: chat?.title ?? null,
    onBench: !chat,
    toolName,
    toolTitle: context.tool?.title?.trim() || toolName,
    askedBy,
    invokedBy: context.invokedBy ?? 'user',
    transcript,
    request: prompt,
  });

  // The executor admits only the slate built above, and nothing above a read,
  // whatever the turn that ran the tool was allowed.
  const toolContext: ToolExecutionContext = {
    chatId: toolScopeId,
    userId,
    ...('operatorSurface' in consultReach ? { operatorSurface: true } : { mountPool: consultReach.mountPool }),
    toolOffer: built.offer,
    customToolEffects: built.customToolEffects,
    pluginToolEffects: built.pluginToolEffects,
    effectCeiling: 'read',
    ...newWardrobeTurnContainers(),
  };

  // The wall clock, through the loop's own signal so the loop stops. The
  // turn's Stop ends the research too, and a waiting stream is kept open.
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, RESEARCH_CONSULT_TIMEOUT_MS);
  const turnStop = currentTurnStopSignal();
  const onTurnStop = () => controller.abort();
  if (turnStop?.aborted) controller.abort();
  else turnStop?.addEventListener('abort', onTurnStop, { once: true });
  const ping = currentTurnKeepAlive();
  const keepAlive = ping ? setInterval(() => void ping(), KEEP_ALIVE_MS) : null;

  // The research is shown while it runs: in the chat it was run from, or on
  // the Workbench for a bench trial. Ended in the `finally`, so a consult that
  // returns on its abort grace stops being shown even if the loop lingers.
  const run = openAgentRun({
    scope: chat?.id ?? WORKBENCH_AGENT_RUN_SCOPE,
    kind: 'custom-tool-research',
    actor: 'Pascal',
    subject: context.tool?.title?.trim() || toolName,
  });

  try {
    const result = await settledOrAborted(
      runOneShotToolLoop({
        repos,
        agentKind: 'drafting',
        userId,
        chatId: chat?.id ?? null,
        connectionProfile,
        apiKey,
        systemPrompt,
        userMessage,
        tools: built,
        toolContext,
        maxAgentTurns,
        controller: run.controller,
        encoder: run.encoder,
        onReasoning: run.reasoning,
        signal: controller.signal,
        logType: 'CUSTOM_TOOL_RESEARCH',
        statusContext: { characterName: 'Pascal', characterId: '' },
        logLabel: 'Custom tool research',
      }),
      controller.signal
    );

    const elapsedMs = Date.now() - startedAt;
    if (!result.ok) {
      const reason =
        result.detail === 'aborted'
          ? timedOut
            ? `the research ran past its ${Math.round(RESEARCH_CONSULT_TIMEOUT_MS / 1000)}s limit`
            : 'the research was stopped'
          : result.detail === 'empty response'
            ? 'the researcher returned nothing'
            : result.detail;
      logger.debug('Custom tool research: ended without an answer', {
        context: CONTEXT,
        chatId: chat?.id ?? null,
        tool: toolName,
        reach,
        reason,
        elapsedMs,
      });
      return { ok: false, reason };
    }

    logger.debug('Custom tool research: finished', {
      context: CONTEXT,
      chatId: chat?.id ?? null,
      tool: toolName,
      reach,
      turns: result.turns,
      toolsExecuted: result.toolsExecuted,
      usage: result.usage,
      elapsedMs,
      salvaged: result.salvaged === true,
      endedWithoutReason: result.endedWithoutReason === true,
    });

    // The loop's salvage text is its own account of running dry, with raw tool
    // results under it. That is for an operator, never for a scene.
    if (result.salvaged) return { ok: false, reason: 'the researcher ran out of turns before it wrote an answer' };

    // An answer that may be cut short is refused too (#1112). Nobody reads it
    // before it is posted, picks an outcome or is filed where later runs take
    // it for fact.
    if (result.endedWithoutReason) {
      return { ok: false, reason: 'the provider never said why the answer stopped, so it may be missing its ending' };
    }

    return {
      ok: true,
      output: result.answer,
      provider: connectionProfile.provider,
      model: connectionProfile.modelName,
      research: { reach, toolsExecuted: result.toolsExecuted },
    };
  } finally {
    run.end();
    clearTimeout(timer);
    if (keepAlive) clearInterval(keepAlive);
    turnStop?.removeEventListener('abort', onTurnStop);
  }
}

/**
 * The loop's result, or `aborted` a short grace after the signal fires. The
 * loop checks its signal between turns and as chunks arrive; a provider that
 * has gone silent sends no chunk to check it on, and a consult must still
 * hand the turn back.
 */
function settledOrAborted<T extends { ok: boolean }>(
  loop: Promise<T>,
  signal: AbortSignal
): Promise<T | { ok: false; detail: string }> {
  return new Promise((resolve, reject) => {
    let grace: ReturnType<typeof setTimeout> | null = null;
    const onAbort = () => {
      grace = setTimeout(() => resolve({ ok: false, detail: 'aborted' }), ABORT_GRACE_MS);
    };
    const done = () => {
      if (grace) clearTimeout(grace);
      signal.removeEventListener('abort', onAbort);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    loop.then(
      (value) => {
        done();
        resolve(value);
      },
      (error) => {
        done();
        reject(error);
      }
    );
  });
}

/** A character's name, raw; null when it cannot be read. */
async function characterNameOf(repos: Repos, characterId: string): Promise<string | null> {
  try {
    return (await repos.characters.findByIdRaw(characterId))?.name?.trim() || null;
  } catch {
    return null;
  }
}
