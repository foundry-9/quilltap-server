/**
 * The one way a tool's message names another tool.
 *
 * A model calls what a message tells it to call, and the executor refuses a tool
 * that is not on the turn's list, so the advice is given only for a tool that the
 * model has. A handler may name its own tool freely.
 *
 * `offer` is what `offerWithinCeiling` (`./effects`) answers, which the executor
 * puts on a handler's context. Without one no tool is named.
 */

import { PathResolutionError } from '@/lib/doc-edit/path-resolver';
import { logger } from '@/lib/logger';

import type { BuiltInToolName, ToolOffer } from './effects';

function isOffered(offer: ToolOffer | undefined, name: string): boolean {
  if (offer?.kind === 'operator' || offer?.names.has(name)) return true;
  logger.debug('A tool is not named in a message: it is not on offer', { context: 'tool-hint', tool: name });
  return false;
}

/** `sentence` when the tool is on this turn's offer, else ''. */
export function toolHint(offer: ToolOffer | undefined, name: BuiltInToolName, sentence: string): string {
  return isOffered(offer, name) ? sentence : '';
}

/** The sentence of the first tool that is offered, else ''. */
export function firstToolHint(
  offer: ToolOffer | undefined,
  hints: ReadonlyArray<readonly [BuiltInToolName, string]>,
): string {
  return hints.find(([name]) => isOffered(offer, name))?.[1] ?? '';
}

/**
 * What to do about a failure, from the advice of a {@link PathResolutionError}: the
 * first sentence whose tool is offered, after a space; '' for any other error. Goes
 * behind the error's message, which names no tool.
 */
export function adviceOf(error: unknown, offer: ToolOffer | undefined): string {
  const advised = error instanceof PathResolutionError
    ? error.advice.find(({ tool }) => isOffered(offer, tool))
    : undefined;
  return advised ? ` ${advised.sentence}` : '';
}
