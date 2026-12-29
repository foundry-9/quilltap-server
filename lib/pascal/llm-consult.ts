/**
 * Custom-tool LLM consults — the real invoker behind `executeCustomTool`'s
 * `llmInvoke` seam.
 *
 * A definition with an `llm` block wants a generated answer folded into its
 * outcome table. This module is the one place that turns that want into an
 * actual provider call, and it does so one of two ways, by the block's mode:
 *
 * - **The plain consult** (no `research`): it resolves the instance's
 *   cheap-LLM selection (the same machinery titling and memory extraction
 *   ride), reroutes to the uncensored profile when the chat is flagged
 *   dangerous, poses the rendered prompt as a single user message with no
 *   framing of ours — the author's prompt is the whole conversation — and
 *   hands back the raw answer.
 * - **The researched consult** (`research: "chat" | "instance"`): it hands the
 *   consult to `researchConsult` (`./llm-research`), a read-only research loop
 *   on Brahma's inline model, with its own framing and its own wall clock.
 *
 * Failure semantics live one level up, in `resolveLlmConsult`
 * (`./custom-tools`): whatever goes wrong here becomes `{ ok: false, reason }`,
 * and the execution core swaps in the author's `errorMessage`. Nothing thrown
 * here ever reaches the fiction.
 *
 * Job-child safe: profile and settings reads pass through the buffered
 * repository proxy, and the provider call itself is plain outbound HTTP — the
 * same shape as every cheap-LLM task the child already runs.
 */

import { getErrorMessage } from '@/lib/error-utils';
import { withTimeout } from '@/lib/promise-timeout';
import { getRepositories } from '@/lib/repositories/factory';
import { buildCheapLLMConfig, getCheapLLMProvider, resolveUncensoredCheapLLMSelection } from '@/lib/llm/cheap-llm';
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution';
import { resolveConciergeSettings } from '@/lib/concierge/resolver';
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override';
import { logger } from '@/lib/logger';
import { MAX_LLM_OUTPUT_LENGTH } from './custom-tool.types';
import type { LlmInvokeOptions, LlmInvoker, LlmInvokeResult } from './custom-tools';
import { MODEL_ROUTE_PREFERENCES, getInstanceSettings } from '@/lib/instance-settings';

const CONTEXT = 'pascal.llm-consult';

/**
 * Hard ceiling on one consult. The cheap-LLM pipeline carries no timeout of
 * its own (provider HTTP clients govern), but a consult blocks a tool call in
 * a live turn — a hung provider must become the author's error message, not a
 * wedged chat.
 */
export const CONSULT_TIMEOUT_MS = 60_000;

/** Who is consulting, and from where. */
export interface CustomToolConsultContext {
  userId: string;
  /**
   * The chat the run belongs to — drives Concierge rerouting and log
   * attribution, and gives a researched consult its conversation and its
   * `chat` reach. Null for Pascal's Workbench, whose bench runs belong to no
   * room and are never rerouted.
   */
  chatId?: string | null;
  /** The rolling character: whose reach a `chat`-reach consult researches in. Null for a run nobody made. */
  characterId?: string | null;
  /** The seat that ran the tool: whose view of the conversation a researched consult reads. */
  callerParticipantId?: string | null;
  /** How the run was reached. A researched consult is told. */
  invokedBy?: 'llm' | 'user' | 'trigger';
  /** The tool consulting, for a researched consult's request and the logs. */
  tool?: { name: string; title?: string };
}

/**
 * Token budget for one consult, scaled from the effective output cap so a
 * long-form consult is not starved at the provider. ~3 characters per token is
 * a safe under-estimate for English-with-markdown, and the floor matches the
 * cheap-LLM pipeline's own (it clamps anything lower up to 2048 anyway). The
 * ceiling keeps a runaway `maxOutput` from requesting an absurd budget —
 * providers clamp to their models' real limits beyond it regardless.
 */
export function consultMaxTokens(maxOutputChars: number): number {
  return Math.min(Math.max(Math.ceil(maxOutputChars / 3), 2048), 32_768);
}


async function consult(
  context: CustomToolConsultContext,
  prompt: string,
  options: LlmInvokeOptions | undefined
): Promise<LlmInvokeResult> {
  const { userId, chatId } = context;
  const repos = getRepositories();

  const [chatSettings, profiles] = await Promise.all([
    getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES }),
    repos.connections.findAll(),
  ]);

  if (profiles.length === 0) {
    return { ok: false, reason: 'no connection profiles are configured' };
  }

  const chat = chatId ? await repos.chats.findById(chatId) : null;

  // Selection priority is the standard cheap-LLM ladder; `profiles[0]` is only
  // the last-resort "current profile" the ladder falls back to when nothing is
  // marked cheap — a consult has no chat-turn profile of its own to offer.
  const config = buildCheapLLMConfig(chatSettings);
  let selection = getCheapLLMProvider(profiles[0], config, profiles);

  const conciergePolicy = resolveConciergeSettings(chatSettings, chat ?? undefined);
  const dangerous = shouldUseUncensoredRoute(chat);
  if (dangerous) {
    selection = resolveUncensoredCheapLLMSelection(selection, true, conciergePolicy, profiles);
  }

  const maxTokens = consultMaxTokens(options?.maxOutputChars ?? MAX_LLM_OUTPUT_LENGTH);


  const task = await executeCheapLLMTask<string>(
    selection,
    // The author's rendered prompt is the entire conversation. No system
    // framing of ours: what the oracle is asked is the author's to write.
    [{ role: 'user', content: prompt }],
    userId,
    (content) => content,
    'custom-tool-consult',
    chatId ?? undefined,
    undefined,
    { conciergePolicy, availableProfiles: profiles, isDangerousChat: dangerous },
    maxTokens
  );

  if (!task.success || typeof task.result !== 'string') {
    return { ok: false, reason: task.error ?? 'the model returned nothing' };
  }

  return { ok: true, output: task.result, provider: selection.provider, model: selection.modelName };
}

/**
 * Build the invoker an entrance hands to `executeCustomTool`. One invoker per
 * run context; each invocation resolves settings and profiles fresh, so a
 * model change is live on the very next roll. Dispatches on the mode the core
 * passes: a `research` reach goes to the research loop, which keeps its own
 * wall clock; anything else is the plain consult.
 */
export function buildCustomToolLlmInvoker(context: CustomToolConsultContext): LlmInvoker {
  return async (prompt: string, options?: LlmInvokeOptions): Promise<LlmInvokeResult> => {
    const research = options?.research;
    logger.debug('Custom tool consult dispatched', {
      context: CONTEXT,
      chatId: context.chatId ?? null,
      tool: context.tool?.name ?? null,
      mode: research ? 'research' : 'plain',
      reach: research ?? null,
    });
    try {
      if (research) {
        // Loaded on demand, never at module load: the research loop imports
        // the tool index (`@/lib/tools`), which imports this module through
        // the run service — a static import here would close that cycle and
        // leave the index half-initialised for whichever side loaded second.
        const { researchConsult } = await import('./llm-research');
        return await researchConsult(context, prompt, {
          maxOutputChars: options?.maxOutputChars ?? MAX_LLM_OUTPUT_LENGTH,
          research,
        });
      }
      // The reason reaches the author's `errorMessage` path, so it is phrased
      // for a person reading a failed roll — seconds, not milliseconds.
      return await withTimeout(
        consult(context, prompt, options),
        CONSULT_TIMEOUT_MS,
        `the consult timed out after ${Math.round(CONSULT_TIMEOUT_MS / 1000)}s`
      );
    } catch (error) {
      return { ok: false, reason: getErrorMessage(error) };
    }
  };
}
