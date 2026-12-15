/**
 * Which tool calls of one model response may run at the same time.
 *
 * A model can ask for several tools in one response. Calls that only look
 * something up do not depend on each other, so they are run together; a call
 * that changes anything runs alone, in the order the model gave. This module
 * is the one place that decides which is which — `processToolCalls`
 * (`lib/services/chat-message/tool-execution.service.ts`) asks it and nothing
 * else does.
 *
 * A call's declared effect is necessary but not enough. `read` and `none`
 * mean "changes no stored state", and several such tools still leave a mark
 * whose order matters: `whisper` and `ask_carina` post a message, `rng` rolls
 * dice the transcript shows in order, `doc_focus` and `help_navigate` move the
 * operator's screen, `read_mail` marks a letter as seen. So a built-in tool
 * runs alongside others only when it is named in
 * {@link PARALLEL_SAFE_BUILT_IN_TOOLS}; a built-in that is not listed runs
 * alone, which is always correct and merely slower. A plugin or MCP tool has
 * no way to post into a chat, so one that declares a `read` or `none` effect
 * for the call is taken at its word; an undeclared one is a `write` and runs
 * alone.
 *
 * @module tools/parallel-calls
 */

import { effectOfToolCall, toolEffectSpecOf, type ToolEffectContext } from './effects';

/**
 * Built-in tools that only read, and whose reads leave no mark: nothing
 * posted, nothing stamped, nothing moved on screen. Add a tool here only after
 * reading its handler; `parallel-calls.test.ts` holds every name to a declared
 * effect no higher than `read`.
 */
export const PARALLEL_SAFE_BUILT_IN_TOOLS: ReadonlySet<string> = new Set<string>([
  // Document stores: reads and listings.
  'doc_grep',
  'doc_list_blobs',
  'doc_list_files',
  'doc_read_blob',
  'doc_read_file',
  'doc_read_frontmatter',
  'doc_read_heading',
  'list_images',
  // The research kit and the record lookups.
  'find_documents',
  'list_documents',
  'lookup_atlas',
  'lookup_character',
  'lookup_chat_state',
  'lookup_conversations',
  'lookup_group',
  'lookup_memories',
  'lookup_messages',
  'lookup_pictures',
  'lookup_project',
  'lookup_wardrobe',
  'read_messages',
  'run_sql',
  // Search.
  'search',
  'search_web',
  'read_conversation',
  'help_search',
  'help_settings',
  // What a character can see of itself and its things.
  'inventory_list',
  'inventory_read',
  'list_mail',
  'project_info',
  'self_inventory',
  'wardrobe_history',
  'wardrobe_list',
  'wardrobe_read',
  // Logs and terminals (listing only: `terminal_read` is left to run alone).
  'log_grep',
  'log_read',
  'terminal_list',
  // Calliope's reference reads.
  'theme_check_contrast',
  'theme_lookup_hooks',
  'theme_lookup_tokens',
  'theme_read_draft',
]);

/** A tool call as the batching sees it: a name and the raw input. */
export interface BatchableToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

/**
 * Whether this call may run while other calls of the same response run. True
 * only for a call that reads (by its effect for *this* input) and is known to
 * leave no mark — see the module note.
 */
export function callMayRunAlongside(
  name: string,
  input: unknown,
  ctx: ToolEffectContext = {},
): boolean {
  const effect = effectOfToolCall(name, input, ctx);
  if (effect !== 'none' && effect !== 'read') return false;
  if (toolEffectSpecOf(name) !== undefined) return PARALLEL_SAFE_BUILT_IN_TOOLS.has(name);
  // Not a built-in: a plugin or MCP tool, admitted on its own declaration.
  return ctx.pluginToolEffects?.has(name) === true;
}

/** One step of a response's tool calls: the call positions that run together. */
export interface ToolCallStep {
  /** Positions in the response's call list, ascending. */
  indices: number[];
  /** True when the step's calls may run at the same time (always false for a step of one). */
  parallel: boolean;
}

/**
 * Split a response's calls into steps, keeping the model's order: each
 * unbroken run of calls that may run alongside others is one step, and every
 * other call is a step of its own. A read after a write therefore still sees
 * the write, and a write never runs while a read before it is in flight.
 */
export function planToolCallSteps(
  calls: readonly BatchableToolCall[],
  ctx: ToolEffectContext = {},
): ToolCallStep[] {
  const steps: ToolCallStep[] = [];
  let run: number[] = [];
  const closeRun = (): void => {
    if (run.length === 0) return;
    steps.push({ indices: run, parallel: run.length > 1 });
    run = [];
  };
  calls.forEach((call, index) => {
    if (callMayRunAlongside(call.name, call.arguments, ctx)) {
      run.push(index);
      return;
    }
    closeRun();
    steps.push({ indices: [index], parallel: false });
  });
  closeRun();
  return steps;
}
