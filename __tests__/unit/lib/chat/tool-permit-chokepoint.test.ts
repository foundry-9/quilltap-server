/**
 * The tool permit fence.
 *
 * Every tool call is admitted by `resolveToolPermit` (`lib/tools/effects.ts`),
 * asked once at the top of `runToolCall`, behind `executeToolCallWithContext`:
 * the tool must be in the seat's offer for this turn, on the right surface, and
 * within the turn's effect ceiling. The offer travels on the tool context
 * (`toolOffer`), so the fence holds three things:
 *
 *  1. the executor asks the permit, and keeps no surface gate of its own;
 *  2. only the sanctioned entry points call the executor;
 *  3. every module that builds a tool context for a loop (or for the
 *     operator's Run Tool) sets `toolOffer` on it — a context without one is
 *     refused at run time, so a missing offer shows up here first.
 */

import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

const SOURCE = ['lib', 'server'] as const
const EXECUTOR = 'lib/chat/tool-executor.ts'
const TURN_TOOLS = 'lib/services/chat-message/turn-tools.service.ts'
const RUN_TOOL = 'server/routes/v1/chats/[id]/actions/run-tool.ts'

/** A call that runs tools, or that builds the context they run in. */
const RUNS_TOOLS =
  /\b(?:processToolCalls|runOneShotToolLoop|runToolLoopCore|executeToolCallWithContext|buildTurnToolContext|createToolContext)\(|:\s*ToolExecutionContext\s*=\s*\{/

/** Loops the pattern above must know, so that a renamed call cannot blind it. */
const KNOWN_LOOPS = [
  'lib/services/carina/carina.service.ts',
  'lib/services/help-chat/orchestrator.service.ts',
  'lib/services/console-engine/engine.ts',
  'lib/services/brahma-console/one-shot.service.ts',
  'lib/services/scenario-builder/scenario-builder.service.ts',
  TURN_TOOLS,
  RUN_TOOL,
]

/** A file that runs tools and never names `toolOffer`, or a known loop that no longer looks like one. */
function loopsWithoutAnOffer(file: FenceFile): Hit[] {
  const site = RUNS_TOOLS.exec(file.code)
  if (!site) return KNOWN_LOOPS.includes(file.rel) ? [{ line: 1, text: 'a known loop that RUNS_TOOLS does not see' }] : []
  return /\btoolOffer\b/.test(file.code) ? [] : [hitAt(file, site.index, site[0].length)]
}

defineFence({
  name: 'calls of the tool permit',
  door: 'executeToolCallWithContext, which asks it once',
  roots: SOURCE,
  sees: [EXECUTOR, 'server/main.ts'],
  find: /\bresolveToolPermit\(/,
  allowed: {
    'lib/tools/effects.ts#resolveToolPermit': { reason: 'the permit itself, declared once', matches: 1 },
    [`${EXECUTOR}#runToolCall`]: { reason: 'the executor asks it once, for each call', matches: 1 },
  },
  catches: ['const permit = resolveToolPermit(name, input, context)'],
  passes: ['const result = await executeToolCallWithContext(call, context)'],
})

defineFence({
  name: "a surface gate of the executor's own",
  door: 'resolveToolPermit (lib/tools/effects.ts)',
  roots: [EXECUTOR],
  sees: [EXECUTOR],
  find: [/!context\.operatorSurface\)/, /isWithinCeiling\(/],
  catches: ['if (isOperatorTool && !context.operatorSurface) refuse()', 'if (!isWithinCeiling(effect, ceiling)) refuse()'],
  passes: ['const permit = resolveToolPermit(name, input, { operatorSurface: context.operatorSurface })'],
})

defineFence({
  name: 'calls of the tool executor',
  door: "processToolCalls, or the operator's Run Tool",
  roots: SOURCE,
  sees: [EXECUTOR, 'server/main.ts'],
  find: /executeToolCallWithContext\(/,
  allowed: {
    [EXECUTOR]: { reason: 'the executor itself, declared once', matches: 1 },
    'lib/services/chat-message/tool-execution.service.ts': {
      reason: 'every model-driven loop dispatches through processToolCalls',
      matches: 1,
    },
    [RUN_TOOL]: { reason: "the operator's Run Tool (OPERATOR_TOOL_OFFER)", matches: 1 },
  },
  catches: ['const result = await executeToolCallWithContext(call, context)'],
  passes: ['const results = await processToolCalls(calls, context, controller, encoder)'],
})

defineFence({
  name: 'tool loops without an offer',
  door: 'toolOffer on the tool context (a context without one is refused at run time)',
  roots: SOURCE,
  sees: [EXECUTOR, ...KNOWN_LOOPS],
  find: loopsWithoutAnOffer,
  // These take a context from their caller and pass it on unchanged; the caller is held to the offer.
  allowed: {
    'lib/services/chat-message/tool-execution.service.ts': "passes its caller's context on",
    'lib/services/chat-message/native-tool-loop.service.ts': "passes its caller's context on",
    'lib/services/chat-message/text-tool-loop.service.ts': "passes its caller's context on",
    'lib/services/agent-loop/one-shot-loop.ts': "passes its caller's context on",
    'lib/services/agent-loop/tool-loop-core.ts': "passes its caller's context on",
  },
  catches: [
    'const results = await processToolCalls(calls, context, controller, encoder)',
    'const result = await runOneShotToolLoop({ toolContext })',
    'const loop = await runToolLoopCore({ toolContext })',
    'const result = await executeToolCallWithContext(call, context)',
    'const context = buildTurnToolContext({ chatId })',
    'const context = createToolContext(chatId, userId)',
    'const context: ToolExecutionContext = { chatId }',
  ],
  passes: [
    'const context: ToolExecutionContext = { chatId, toolOffer }\nawait runOneShotToolLoop({ context })',
    'function run(context: ToolExecutionContext) {}',
  ],
})

defineFence({
  name: "the Salon turn's offer",
  door: "buildTurnToolContext, which takes the offer from the turn's slate",
  roots: SOURCE,
  sees: [TURN_TOOLS, 'server/main.ts'],
  find: /toolContext\.toolOffer\s*=\s*slate\.toolOffer/,
  allowed: {
    [`${TURN_TOOLS}#buildTurnToolContext`]: { reason: 'the door itself, sets it once', matches: 1 },
  },
  catches: ['toolContext.toolOffer = slate.toolOffer'],
  passes: ['const { toolOffer } = slate'],
})
