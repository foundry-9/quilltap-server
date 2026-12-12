/**
 * No tool loop runs in silence.
 *
 * A tool loop converses with a model and runs tools until it has an answer —
 * minutes, sometimes. Every one of them shows its work while it happens, one
 * of two ways:
 *
 *  - **a stream of its own**: the operator is watching the stream the loop
 *    writes its tool frames to (a Salon turn, a console, the help chat, the
 *    Scenario Builder, Atlas lore, the wardrobe designer);
 *  - **an agent run**: a loop started from inside something else opens a run
 *    in the registry (`openAgentRun`, `lib/agent-runs/registry.ts`) and writes
 *    through the run's controller and encoder, and the log is read wherever
 *    the loop could have been started from.
 *
 * This fence holds three things:
 *
 *  1. every module that runs a loop (`runOneShotToolLoop`, `runToolLoopCore`,
 *     or `processToolCalls` directly) is listed here with which of the two it is — a new loop is a
 *     failure until it is given one;
 *  2. a module listed as an agent run opens one and ends it in a `finally`;
 *  3. nobody makes a controller that swallows frames except the registry.
 *
 * @jest-environment node
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const SCAN_DIRS = ['lib', 'app']

/** How a loop shows its work. */
type Showing = 'stream' | 'agent-run' | 'pass-through'

/**
 * Every module that calls `runOneShotToolLoop`, `runToolLoopCore` or
 * `processToolCalls`. `pass-through` is a loop helper itself: it writes to whatever controller
 * its caller hands it, and the caller is the one held to the rule.
 */
const LOOPS: Record<string, Showing> = {
  // The Salon turn: tool frames go down the turn's own stream.
  'lib/services/chat-message/native-tool-loop.service.ts': 'stream',
  'lib/services/chat-message/text-tool-loop.service.ts': 'stream',
  // The consoles (Brahma, Calliope) and the help chat: their own streams.
  'lib/services/console-engine/engine.ts': 'stream',
  'lib/services/help-chat/orchestrator.service.ts': 'stream',
  // One-shot runs with a dialog watching: the route's stream.
  'lib/services/scenario-builder/scenario-builder.service.ts': 'stream',
  'lib/services/atlas-lore/atlas-lore.service.ts': 'stream',
  'lib/services/wardrobe-design/wardrobe-design.service.ts': 'stream',
  // Loops started from inside something else: an agent run.
  'lib/services/carina/carina.service.ts': 'agent-run',
  'lib/services/brahma-console/one-shot.service.ts': 'agent-run',
  'lib/pascal/llm-research.ts': 'agent-run',
  // The shared loop: writes to its caller's controller, which is required.
  'lib/services/agent-loop/one-shot-loop.ts': 'pass-through',
  // The per-turn core under the console engine and the one-shot loop: the
  // same, with the controller required.
  'lib/services/agent-loop/tool-loop-core.ts': 'pass-through',
}

/** Where `processToolCalls` and the registry's own sink are defined. */
const DEFINES_PROCESS_TOOL_CALLS = 'lib/services/chat-message/tool-execution.service.ts'
const REGISTRY = 'lib/agent-runs/registry.ts'

/** Comments are stripped so a mention in prose never counts as a call. */
function sourceFiles(): Array<{ rel: string; text: string }> {
  return readSourceFiles({ roots: SCAN_DIRS, includeTests: true, exclude: [/(^|\/)__tests__\//] }).map(
    ({ rel, text }) => ({ rel, text: stripComments(text) }),
  )
}

describe('no silent tool loop', () => {
  const files = sourceFiles()
  const textOf = (rel: string) => files.find((f) => f.rel === rel)?.text ?? ''

  it('every module that runs a tool loop is listed with how it shows its work', () => {
    const running = files
      .filter((f) => f.rel !== DEFINES_PROCESS_TOOL_CALLS)
      .filter((f) => /\b(runOneShotToolLoop|runToolLoopCore|processToolCalls)\(/.test(f.text))
      // The loop helper's own definition is a call-shaped match too.
      .map((f) => f.rel)
      .sort()

    expect(running).toEqual(Object.keys(LOOPS).sort())
  })

  it('a loop shown as an agent run opens one, writes through it, and ends it in a finally', () => {
    for (const [rel, showing] of Object.entries(LOOPS)) {
      if (showing !== 'agent-run') continue
      const text = textOf(rel)
      expect({ rel, opens: /\bopenAgentRun\(/.test(text) }).toEqual({ rel, opens: true })
      expect({ rel, controller: /\brun\.controller\b/.test(text) }).toEqual({ rel, controller: true })
      expect({ rel, encoder: /\brun\.encoder\b/.test(text) }).toEqual({ rel, encoder: true })
      expect({ rel, reasoning: /\brun\.reasoning\b/.test(text) }).toEqual({ rel, reasoning: true })
      expect({ rel, ends: /finally\s*\{[^}]*\brun\.end\(\)/.test(text) }).toEqual({ rel, ends: true })
    }
  })

  it('a loop with a stream of its own does not also open an agent run', () => {
    for (const [rel, showing] of Object.entries(LOOPS)) {
      if (showing !== 'stream') continue
      expect({ rel, opens: /\bopenAgentRun\(/.test(textOf(rel)) }).toEqual({ rel, opens: false })
    }
  })

  it('the shared loop requires a controller and never invents one', () => {
    const loop = textOf('lib/services/agent-loop/one-shot-loop.ts')
    expect(loop).toMatch(/\n\s*controller: StreamController\n/)
    expect(loop).not.toMatch(/controller\?: StreamController/)
    expect(loop).not.toMatch(/opts\.controller \?\?/)
    const core = textOf('lib/services/agent-loop/tool-loop-core.ts')
    expect(core).toMatch(/\n\s*controller: StreamController\n/)
    expect(core).not.toMatch(/controller\?: StreamController/)
    expect(core).not.toMatch(/opts\.controller \?\?/)
  })

  it('only the registry makes a controller that swallows what is written to it', () => {
    const sinks = files.filter((f) => /enqueue:\s*\(\)\s*=>\s*\{\s*\}/.test(f.text)).map((f) => f.rel)
    expect(sinks).toEqual([REGISTRY])
  })
})
