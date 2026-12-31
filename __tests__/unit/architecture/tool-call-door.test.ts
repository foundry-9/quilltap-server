/**
 * Every tool runs through a door that marks its writes (refactor 5.1, S9.P33, #1512).
 *
 * In the job child a tool answers at once, and the parent makes its writes later. One
 * that it cannot make, the store being frozen by then, is told to the chat by the call
 * it is of (`lib/background-jobs/host/undone-work.ts`). A handler called past the door
 * would buffer writes that carry no call, and what becomes of them would be told to
 * nobody. That the replay answers for every kind of store write is held by
 * `frozen-store-replay-told.integration.test.ts`.
 *
 * Not seen: a handler reached under another name or through the wardrobe's and the
 * Inventory's tables of handlers, or passed on as a value.
 */

import { defineFence } from '../../helpers/fence'

defineFence({
  name: 'a tool runs outside asToolCall',
  door: 'executeToolCallWithContext (lib/chat/tool-executor.ts) for a tool call, runCustomTool (lib/pascal/run-service.ts) for a custom tool',
  roots: ['lib', 'server'],
  // The two tables of handlers that runToolCall looks a tool up in.
  exclude: ['lib/tools/handlers/wardrobe-tool-table.ts', 'lib/tools/handlers/inventory-tool-table.ts'],
  sees: ['lib/chat/tool-executor.ts', 'lib/pascal/run-service.ts', 'lib/background-jobs/handlers/autonomous-room-turn.ts'],
  find: /(?<!function )\b(?:runToolCall|applyCustomToolEffects|execute(?:SendMail|State|DocEdit|RunCustom|EditCustom|Inventory\w+|Wardrobe\w+)Tool)\(/g,
  allowed: {
    'lib/chat/tool-executor.ts#executeToolCallWithContext': 'the door: inside asToolCall',
    'lib/chat/tool-executor.ts#runToolCall': 'what the door runs',
    'lib/pascal/run-service.ts#applyEffects': 'the run of a custom tool: called inside asToolCall',
  },
  catches: [
    'await executeSendMailTool(input, context)',
    'const out = await executeWardrobeCreateTool({ title }, context)',
    'await applyCustomToolEffects({ effects })',
  ],
  passes: ['await executeToolCallWithContext(call, context)', 'export async function executeStateTool(input: unknown) {}'],
})

defineFence({
  name: 'a door stops marking',
  door: 'asToolCall (lib/process/tool-call.ts)',
  roots: ['lib'],
  sees: ['lib/chat/tool-executor.ts', 'lib/pascal/run-service.ts'],
  find: /(?<!function )\basToolCall\(/g,
  allowed: {
    'lib/chat/tool-executor.ts#executeToolCallWithContext': { reason: 'every tool call', matches: 1 },
    'lib/pascal/run-service.ts#runCustomTool': { reason: 'a custom tool that a phrase started has no call around it, and its outcome its own readers', matches: 1 },
  },
  catches: ['return asToolCall({ tool, callerId }, work)'],
  passes: ['export function asToolCall<T>(call: Call, work: () => Promise<T>) {}'],
})
