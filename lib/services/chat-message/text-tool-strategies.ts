/**
 * The text formats a Salon turn's tool calls can be written in: how each is
 * recognised, read, and taken out of the reply.
 *
 * `runTurnTextToolPasses` (`turn-tools.service.ts`) runs a pass for each. A
 * reply that broke off with an error never gets that far, so what is kept of it
 * goes through `stripBrokenReplyMarkers`, which uses the same strategies.
 *
 * @module services/chat-message/text-tool-strategies
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { getProvider } from '@/lib/plugins/provider-registry'
import { hasTextBlockMarkers } from '@/lib/tools'
import { stripUnfinishedTextBlock } from '@/lib/tools/legacy/text-block-parser'
import { findSimpleJsonCall, stripUnfinishedSimpleJson } from '@/lib/tools/simple-json-parser'
import { UNREADABLE_CALL_NAME } from '@/lib/tools/unreadable-call'
import type { ConnectionProfile } from '@/lib/schemas/types'
import {
  formatSimpleJsonToolResult,
  hasSimpleJsonInResponse,
  parseSimpleJsonFromResponse,
  parseTextBlocksFromResponse,
  SIMPLE_JSON_STOP,
  stripSimpleJsonFromResponse,
  stripTextBlockMarkersFromResponse,
} from './pseudo-tool.service'
import { unfinishedTextBlockCalls } from './requested-tool-calls'
import type { ParsedTextToolCall, TextToolStrategy } from './text-tool-loop.service'
import type { TurnToolMode } from './types'

const logger = createServiceLogger('TextToolStrategies')

/** Text-block and provider-marker results are framed the same way. */
const formatBracketedToolResult = (toolName: string, content: string) => `[Tool Result: ${toolName}]\n${content}`

/** The text-markup hooks of a provider's plugin, all three of them. */
interface ProviderMarkupHooks {
  hasTextToolMarkers: (text: string) => boolean
  parseTextToolCalls: (text: string) => ParsedTextToolCall[]
  stripTextToolMarkers: (text: string) => string
}

/** Private-use characters around a number: no markup, and no white space for a strip to close up. */
const SET_ASIDE = /\uE000(\d+)\uE001/g

/** Where a piece of a text stands: `[start, end)`. */
type Span = [start: number, end: number]

/**
 * The closed blocks of a provider's markup that open in `[from, to)`. A plugin
 * offers no hook for that: a block is what stands between an opening tag that it
 * takes for a marker and the closing tag of the same name, if its strip takes
 * all of it out.
 */
function* closedBlocks(text: string, hooks: ProviderMarkupHooks, from = 0, to = text.length): Generator<Span> {
  const opening = /<([a-z_][\w:-]*)[^<>]*>/gi
  opening.lastIndex = from
  let match: RegExpExecArray | null
  while ((match = opening.exec(text)) !== null && match.index < to) {
    if (!hooks.hasTextToolMarkers(match[0])) continue
    const closing = new RegExp(`</${match[1]}>`, 'gi')
    closing.lastIndex = opening.lastIndex
    if (!closing.test(text)) continue
    const block: Span = [match.index, closing.lastIndex]
    if (hooks.stripTextToolMarkers(text.slice(...block)).trim() !== '') continue
    opening.lastIndex = block[1]
    yield block
  }
}

/**
 * The block of the provider's markup, opening in `[from, call start)`, that a
 * Simple JSON call is quoted in. One that ends inside the call holds it only if
 * the provider's reader reads the block: otherwise its opening tag is prose, and
 * the closing tag is a word in the call's own arguments.
 */
function blockAroundCall(text: string, from: number, [start, end]: Span, hooks: ProviderMarkupHooks): Span | null {
  for (const block of closedBlocks(text, hooks, from, start)) {
    if (block[1] <= start) continue
    if (block[1] >= end || hooks.parseTextToolCalls(text.slice(...block)).length > 0) return block
  }
  return null
}

/**
 * The Simple JSON calls of a text, without the ones quoted in the provider's own
 * markup. The tag that opens first wins, whichever format it is of.
 */
function simpleJsonCallsOutsideMarkup(text: string, hooks: ProviderMarkupHooks): Span[] {
  const spans: Span[] = []
  let from = 0
  for (;;) {
    const call = findSimpleJsonCall(text, from)
    if (!call) return spans
    const around = blockAroundCall(text, from, call, hooks)
    if (!around) spans.push(call)
    from = (around ?? call)[1]
  }
}

/**
 * A text without its Simple JSON calls, a token in the place of each, and the
 * way back. A text that already holds such a token is left as it is.
 */
function setSimpleJsonCallsAside(text: string, hooks: ProviderMarkupHooks): { rest: string; restore: (rest: string) => string } {
  const spans = text.includes('\uE000') ? [] : simpleJsonCallsOutsideMarkup(text, hooks)
  if (spans.length === 0) return { rest: text, restore: (rest) => rest }
  let rest = ''
  let from = 0
  spans.forEach(([start, end], index) => {
    rest += `${text.slice(from, start)}\uE000${index}\uE001`
    from = end
  })
  return {
    rest: rest + text.slice(from),
    restore: (stripped) => stripped.replace(SET_ASIDE, (_token, index) => text.slice(...spans[Number(index)])),
  }
}

/** The closed blocks of a provider's markup that its own reader reads no call from. */
function unreadableBlocks(text: string, hooks: ProviderMarkupHooks): string[] {
  return [...closedBlocks(text, hooks)]
    .map((block) => text.slice(...block))
    .filter((block) => hooks.parseTextToolCalls(block).length === 0)
}

const withoutWhiteSpace = (text: string) => text.replace(/\s+/g, '')

/**
 * The strategy for the provider's own markup. A whole block that its reader
 * cannot read is one call marked `argumentsUnreadable`, so that the model is
 * told; an opening tag alone is prose.
 *
 * In a Simple JSON turn the calls in the format the prompt taught are set aside
 * first, in the text of every hook. `<tool_call>` is a tag of both, and this
 * pass runs first: it would take a closed call out, close up the white space in
 * an open one, or run markup that stands in a call's own arguments. A call
 * quoted in the arguments of the provider's markup stays where it is: there the
 * hooks must read the model's own words.
 */
function providerMarkupStrategy(hooks: ProviderMarkupHooks, resolvedToolMode: TurnToolMode): TextToolStrategy {
  const aside = (text: string) =>
    resolvedToolMode === 'simple-json' ? setSimpleJsonCallsAside(text, hooks) : { rest: text, restore: (rest: string) => rest }
  return {
    name: 'provider-text-markers',
    hasMarkers: (text) => hooks.hasTextToolMarkers(aside(text).rest),
    parse: (text) => {
      const { rest } = aside(text)
      const unreadable = unreadableBlocks(rest, hooks)
      if (unreadable.length > 0) {
        logger.warn('Tool markup in the reply could not be read; the model will be told', {
          blocks: unreadable.length,
          chars: unreadable.reduce((sum, block) => sum + block.length, 0),
        })
      }
      return [
        ...hooks.parseTextToolCalls(rest),
        ...unreadable.map(() => ({
          name: UNREADABLE_CALL_NAME,
          arguments: {},
          argumentsUnreadable: true as const,
          unreadableForm: 'markup' as const,
        })),
      ]
    },
    strip: (text) => {
      const { rest, restore } = aside(text)
      const stripped = hooks.stripTextToolMarkers(rest)
      // Its strip also closes up white space, which is the reply's own when there was nothing to take out.
      return withoutWhiteSpace(stripped) === withoutWhiteSpace(rest) ? text.trim() : restore(stripped)
    },
    formatToolResult: formatBracketedToolResult,
  }
}

/**
 * The strategies of one turn: the provider's own markers (null when its plugin
 * recognises none), and the format the prompt taught. A native turn taught
 * none and gets Text-block, which some models write unasked.
 *
 * Only a turn that was taught a format has its half-written call reported and
 * taken out of a reply that ended early. In a native turn `[[State]]` is a
 * link, though a tool goes by that name, and what follows it is prose.
 */
export function textToolStrategies(
  resolvedToolMode: TurnToolMode,
  profile: Pick<ConnectionProfile, 'provider' | 'modelName'>,
): { providerMarkers: TextToolStrategy | null; taught: TextToolStrategy } {
  const toolHooks = getProvider(profile.provider)?.text?.tools
  const { hasTextToolMarkers, parseTextToolCalls, stripTextToolMarkers } = toolHooks ?? {}
  const providerMarkers = hasTextToolMarkers && parseTextToolCalls && stripTextToolMarkers
    ? providerMarkupStrategy({ hasTextToolMarkers, parseTextToolCalls, stripTextToolMarkers }, resolvedToolMode)
    : null

  const taught: TextToolStrategy = resolvedToolMode === 'simple-json'
    ? {
        name: 'simple-json',
        hasMarkers: hasSimpleJsonInResponse,
        parse: (response) => parseSimpleJsonFromResponse(response, { provider: profile.provider, model: profile.modelName }),
        strip: stripSimpleJsonFromResponse,
        stripUnfinished: stripUnfinishedSimpleJson,
        formatToolResult: formatSimpleJsonToolResult,
        stopSequences: SIMPLE_JSON_STOP,
      }
    : {
        name: 'text-block',
        hasMarkers: hasTextBlockMarkers,
        parse: parseTextBlocksFromResponse,
        strip: stripTextBlockMarkersFromResponse,
        ...(resolvedToolMode === 'text-block'
          ? { parseUnfinished: unfinishedTextBlockCalls, stripUnfinished: stripUnfinishedTextBlock }
          : {}),
        formatToolResult: formatBracketedToolResult,
      }
  return { providerMarkers, taught }
}

/**
 * The text up to the first of the provider's opening tags. Called on text whose
 * whole blocks are out, so a tag still there was never closed. A plugin offers
 * no hook for that; it only says whether a text holds a marker.
 */
function beforeOpenProviderTag(text: string, hasMarkers: (text: string) => boolean): string {
  if (!hasMarkers(text)) return text
  for (let at = text.indexOf('<'); at !== -1;) {
    const next = text.indexOf('<', at + 1)
    if (hasMarkers(text.slice(at, next === -1 ? undefined : next))) return text.slice(0, at)
    at = next
  }
  return text
}

/**
 * What is kept of a reply that broke off with an error: its prose, without the
 * tool calls written in it, finished or not. Half a call can hold the words of
 * a whisper.
 *
 * `brokenFrom` is where the response that broke off begins. The ones before it
 * had finished, and an open marker in them is prose, as it is for the pass that
 * read them. Stripping twice changes nothing, so text that a pass has already
 * been through may be given again.
 *
 * One thing is kept on purpose: in a native turn an open `[[…]]` block, since
 * the turn was taught no text format and `[[Harbor]]` in it is a link
 * ({@link textToolStrategies}).
 */
export function stripBrokenReplyMarkers(
  text: string,
  turn: {
    resolvedToolMode: TurnToolMode
    profile: Pick<ConnectionProfile, 'provider' | 'modelName'>
    brokenFrom: number
  },
): string {
  const { providerMarkers, taught } = textToolStrategies(turn.resolvedToolMode, turn.profile)
  const withoutBlocks = (part: string, strategy: TextToolStrategy) =>
    strategy.hasMarkers(part) ? strategy.strip(part) : part

  const head = text.slice(0, turn.brokenFrom)
  const tail = text.slice(turn.brokenFrom)

  let whole = withoutBlocks(head, taught)
  let broken = withoutBlocks(taught.stripUnfinished?.(tail) ?? tail, taught)
  if (providerMarkers) {
    whole = withoutBlocks(whole, providerMarkers)
    broken = beforeOpenProviderTag(withoutBlocks(broken, providerMarkers), providerMarkers.hasMarkers)
  }

  // A strip trims what it returns; the two parts keep the space that was between them.
  const gap = head.slice(head.trimEnd().length) + tail.slice(0, tail.length - tail.trimStart().length)
  const kept = [whole.trimEnd(), broken.trimStart()].filter(Boolean).join(gap)
  if (kept.length !== text.length) {
    logger.debug('Took tool-call markers out of a reply that broke off', {
      provider: turn.profile.provider,
      resolvedToolMode: turn.resolvedToolMode,
      before: text.length,
      after: kept.length,
    })
  }
  return kept
}
