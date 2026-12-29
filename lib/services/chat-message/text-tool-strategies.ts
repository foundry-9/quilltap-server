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
import { stripUnfinishedSimpleJson } from '@/lib/tools/simple-json-parser'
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
import type { TextToolStrategy } from './text-tool-loop.service'
import type { TurnToolMode } from './types'

const logger = createServiceLogger('TextToolStrategies')

/** Text-block and provider-marker results are framed the same way. */
const formatBracketedToolResult = (toolName: string, content: string) => `[Tool Result: ${toolName}]\n${content}`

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
  const providerMarkers: TextToolStrategy | null =
    toolHooks?.hasTextToolMarkers && toolHooks.parseTextToolCalls && toolHooks.stripTextToolMarkers
      ? {
          name: 'provider-text-markers',
          hasMarkers: toolHooks.hasTextToolMarkers,
          parse: toolHooks.parseTextToolCalls,
          strip: toolHooks.stripTextToolMarkers,
          formatToolResult: formatBracketedToolResult,
        }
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
