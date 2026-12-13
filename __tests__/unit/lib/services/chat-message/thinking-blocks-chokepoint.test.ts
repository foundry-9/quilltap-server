/**
 * The `thinkingBlocks` field goes back to the provider in a tool loop, and
 * nowhere else (#548).
 *
 * A provider that must have its thinking blocks back on the assistant
 * tool-call turn (Anthropic, with thinking on) returns them, opaque, as a
 * response's `thinkingBlocks`. The host hands the field back on the next
 * request of the same tool loop and never stores, shows, exports or logs it.
 * This fence covers the field's name only; the behaviour tests (tool-loop-core,
 * the native loop, the finalizer, buildConversationMessages) show it is not
 * saved or sent in a later turn, and the provider's raw response, saved with
 * the reply as before, is outside it. It holds:
 *
 *  1. only the modules listed here name `thinkingBlocks` (a repository, a
 *     schema, the finalizer, an export, a route or a component that names it
 *     fails);
 *  2. outside the door (`tool-call-threading.ts`) and the transport
 *     (`streaming.service.ts`), the field is only read off a stream chunk,
 *     kept on the turn's streaming state, declared on a type, or handed to
 *     `buildAssistantToolCallMessage` — never put on a message by hand;
 *  3. every module that runs a native tool loop threads the assistant
 *     tool-call turn through `buildAssistantToolCallMessage`, and every call
 *     of it passes `thinkingBlocks` — and the response's `reasoningContent`
 *     and `thoughtSignature` beside them (#654), which DeepSeek and Gemini
 *     need back on the same turn.
 *
 * @jest-environment node
 */

import { readSourceFiles, stripComments } from '../../../../helpers/source-tree'

const SCAN_DIRS = ['lib', 'app', 'components']

const DOOR = 'lib/services/chat-message/tool-call-threading.ts'
const TRANSPORT = 'lib/services/chat-message/streaming.service.ts'

/** Every module that may name `thinkingBlocks`, and why. */
const NAMES_THE_FIELD: Record<string, string> = {
  [DOOR]: 'the door: the only place the field is put on a message',
  [TRANSPORT]: 'hands a message\'s field to the plugin and a chunk\'s back to the caller',
  'lib/services/chat-message/types.ts': 'StreamingState: the Salon turn\'s in-memory state',
  'lib/services/chat-message/primary-stream.service.ts': 'keeps the primary response\'s blocks on the turn state',
  'lib/services/chat-message/provider-failover.service.ts': 'keeps a re-stream\'s blocks; clears them on a swap',
  'lib/services/chat-message/text-tool-loop.service.ts': 'keeps a text-tool pass\'s blocks beside its raw response',
  'lib/services/chat-message/native-tool-loop.service.ts': 'the Salon\'s native loop',
  'lib/services/agent-loop/tool-loop-core.ts': 'the console engine\'s and the one-shot loop\'s core',
  'lib/services/help-chat/orchestrator.service.ts': 'the help chat\'s loop',
  'lib/services/carina/carina.service.ts': 'the Carina answerer\'s loop',
}

/**
 * Modules that call `processToolCalls` but thread no assistant tool-call turn.
 * Every other caller must thread through the door.
 */
const NO_TOOL_CALL_TURN: Record<string, string> = {
  'lib/services/chat-message/tool-execution.service.ts': 'defines processToolCalls',
  'lib/services/chat-message/text-tool-loop.service.ts': 'text tools: the results are threaded as prose, with no call ids',
}

const FIELD = /\bthinkingBlocks\b/g
const NAMES_FIELD = /\bthinkingBlocks\b/

/** The spans of every `buildAssistantToolCallMessage(...)` call, by balanced parentheses. */
function doorCallSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  const re = /\bbuildAssistantToolCallMessage\(/g
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    let depth = 0
    let end = match.index + match[0].length - 1
    for (; end < text.length; end++) {
      if (text[end] === '(') depth++
      else if (text[end] === ')' && --depth === 0) break
    }
    spans.push([match.index, end + 1])
  }
  return spans
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

describe('thinking blocks stay in the tool loop (#548)', () => {
  const files = readSourceFiles({ roots: SCAN_DIRS, extensions: ['.ts', '.tsx'] }).map(({ rel, text }) => ({
    rel,
    text: stripComments(text),
  }))
  const textOf = (rel: string) => files.find((f) => f.rel === rel)?.text ?? ''

  it('only the listed modules name the field', () => {
    const naming = files.filter((f) => NAMES_FIELD.test(f.text)).map((f) => f.rel)
    expect(naming.filter((rel) => !(rel in NAMES_THE_FIELD))).toEqual([])
    // A stale entry is a failure too: the list says where the field lives.
    expect(Object.keys(NAMES_THE_FIELD).filter((rel) => !naming.includes(rel))).toEqual([])
  })

  it('outside the door and the transport, the field is read off a chunk, kept on turn state, declared, or handed to the door', () => {
    const offenders: string[] = []
    for (const rel of Object.keys(NAMES_THE_FIELD)) {
      if (rel === DOOR || rel === TRANSPORT) continue
      const text = textOf(rel)
      const spans = doorCallSpans(text)
      for (const match of text.matchAll(FIELD)) {
        const at = match.index ?? 0
        if (spans.some(([start, end]) => at >= start && at < end)) continue
        const before = text.slice(Math.max(0, at - 12), at)
        const after = text.slice(at + match[0].length, at + match[0].length + 2)
        const ok =
          /\bchunk\.$/.test(before) ||
          /\b(streaming|state)\.$/.test(before) ||
          after === '?:'
        if (!ok) offenders.push(`${rel}:${lineOf(text, at)}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('every native tool loop threads its tool-call turn through the door, with the blocks', () => {
    const loops = files
      .filter((f) => /\bprocessToolCalls\(/.test(f.text))
      .map((f) => f.rel)
      .filter((rel) => !(rel in NO_TOOL_CALL_TURN))
    expect(loops.length).toBeGreaterThan(0)
    expect(loops.filter((rel) => !/\bbuildAssistantToolCallMessage\(/.test(textOf(rel)))).toEqual([])

    const callsWithoutBlocks: string[] = []
    for (const f of files) {
      if (f.rel === DOOR) continue
      for (const [start, end] of doorCallSpans(f.text)) {
        if (!/\bthinkingBlocks\s*:/.test(f.text.slice(start, end))) {
          callsWithoutBlocks.push(`${f.rel}:${lineOf(f.text, start)}`)
        }
      }
    }
    expect(callsWithoutBlocks).toEqual([])
  })

  it('every call of the door passes the response\'s reasoning and thought signature too (#654)', () => {
    const missing: string[] = []
    let calls = 0
    for (const f of files) {
      if (f.rel === DOOR) continue
      for (const [start, end] of doorCallSpans(f.text)) {
        calls++
        const span = f.text.slice(start, end)
        for (const field of ['reasoningContent', 'thoughtSignature']) {
          if (!new RegExp(`\\b${field}\\s*:`).test(span)) missing.push(`${f.rel}:${lineOf(f.text, start)} (${field})`)
        }
      }
    }
    expect(calls).toBeGreaterThan(0)
    expect(missing).toEqual([])
  })

  it('the door is where the field is put on a message', () => {
    expect(textOf(DOOR)).toMatch(/\{\s*thinkingBlocks:\s*opts\.thinkingBlocks\s*\}/)
  })
})
