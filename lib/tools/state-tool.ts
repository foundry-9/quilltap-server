/**
 * State Tool Definition
 *
 * Provides a tool interface for LLMs to manage persistent state:
 * - Fetch state (from chat, project, or merged)
 * - Set state at a path
 * - Delete state at a path
 *
 * State can be used for games, inventory tracking, session data,
 * and any other persistent information needed during roleplay.
 */

import { computedToolEffect, type ToolEffectSpec } from './effect-types';
import { z } from 'zod'
import { zodToOpenAISchema } from './zod-to-openai-schema'

/**
 * Operation types for state management
 */
export type StateOperation = 'fetch' | 'set' | 'delete';

/**
 * Context for state operations. State cascades across four tiers, narrowest
 * winning: chat → project → group → general.
 * - 'chat': chat-specific state only
 * - 'project': the chat's project state only
 * - 'group': the responding character's group state (see the `group` param)
 * - 'general': instance-wide state shared by every chat
 * - When not specified for fetch: returns the merged cascade (chat wins).
 */
export type StateContext = 'chat' | 'project' | 'group' | 'general';

/**
 * Zod schema for the state tool's input.
 */
export const stateToolInputSchema = z.object({
  operation: z
    .enum(['fetch', 'set', 'delete'])
    .describe(
      'Operation to perform: "fetch" reads state, "set" updates a value, "delete" removes a value.'
    ),
  context: z
    .enum(['chat', 'project', 'group', 'general'])
    .describe(
      'Which tier to operate on: "chat" (this conversation), "project" (its project), ' +
      '"group" (a group you belong to — see the "group" parameter), or "general" (instance-wide). ' +
      'For fetch without context, returns the merged cascade where narrower tiers win ' +
      '(chat over project over group over general). Set/delete without context default to "chat".'
    )
    .optional(),
  group: z
    .string()
    .describe(
      'Group name or ID; required with context "group" when the character belongs to more than one group.'
    )
    .optional(),
  path: z
    .string()
    .describe(
      'Path to the state value using dot notation and array indexing. ' +
      'Examples: "player.health", "inventory[0].name", "gameState.turn". ' +
      'Omit or use empty string to access root state object.'
    )
    .optional(),
  value: z
    .unknown()
    .describe(
      'Value to set at the path (required for "set" operation). Can be any JSON value.'
    )
    .optional(),
})

/**
 * Input parameters for the state tool
 */
export type StateToolInput = z.infer<typeof stateToolInputSchema>;

/**
 * Output from the state tool
 */
export interface StateToolOutput {
  success: boolean;
  operation: StateOperation;
  context?: StateContext;
  /** Path that was accessed/modified */
  path?: string;
  /** Current value at path (for fetch/set) */
  value?: unknown;
  /** Previous value at path (for set/delete) */
  previousValue?: unknown;
  /** Error message if operation failed */
  error?: string;
}

/**
 * Tool definition compatible with OpenAI's tool_calls format
 */
export const stateToolDefinition = {
  type: 'function',
  function: {
    name: 'state',
    description:
      'Manage persistent state for games, inventory, session data, and other information that should persist across messages. ' +
      'State cascades across four tiers, narrowest winning: chat → project → group → general. ' +
      'A fetch with no context returns the merged view; set/delete with no context default to the chat tier. ' +
      'Use "fetch" to read state, "set" to update values, "delete" to remove values. ' +
      'Paths support dot notation (player.health) and array indexing (inventory[0]). ' +
      'Keys starting with underscore (_) are user-only and should not be modified by AI.',
    parameters: zodToOpenAISchema(stateToolInputSchema),
  },
};

/**
 * Helper to validate tool input parameters
 */
export function validateStateInput(input: unknown): StateToolInput | null {
  const parsed = stateToolInputSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/**
 * What this tool does to the world: `fetch` reads, `set` writes, and `delete`
 * destroys. A deleted key can be set again, but the value it held cannot be
 * got back from inside Quilltap, and the general, group and project tiers
 * reach well past the chat the call was made in — so an autonomous room
 * without destructive permission, or an Act-tier Storyteller turn, is refused
 * the delete and keeps `fetch` and `set`.
 */
export const stateToolEffect: ToolEffectSpec = computedToolEffect({
  schema: stateToolInputSchema,
  resolve: (input) => (input.operation === 'fetch' ? 'read' : input.operation === 'delete' ? 'destroy' : 'write'),
  maxEffect: 'destroy',
  notes: {
    read: 'This turn allows only `operation: "fetch"`; `set` and `delete` will be refused.',
    write: 'This turn allows `operation: "fetch"` and `"set"`; `"delete"` will be refused.',
  },
});
