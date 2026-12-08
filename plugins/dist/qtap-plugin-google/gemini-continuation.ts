/**
 * Automatic continuation, as `@google/genai` 2.32.0 did it (on by default).
 *
 * Gemini may stop a generation at its per-request limit: the first candidate
 * carries a `continuationToken`, with `finishReason: 'CONTINUATION'` at the
 * end of a request (or no finish reason, on a checkpoint partway through a
 * stream). The same request sent again with that token resumes the
 * generation. This module is the SDK's logic for it, ported so the plugin's
 * `fetch` client asks and answers exactly as the SDK did
 * (`google-stream-parity.test.ts` holds it to recordings made through the SDK):
 *
 * - **Answered** (`generateContent`): while the answer carries a token and a
 *   resumable finish reason, ask again with the token; then merge the answers
 *   ({@link mergeContinuationResponses}): parts and lists joined, counts
 *   summed, usage summed per field and per modality, safety ratings kept once
 *   per category (the latest), grounding supports re-pointed past the earlier
 *   parts and chunks, the last answer's finish reason and token.
 * - **Streamed**: {@link StreamContinuation} watches each request's chunks (a
 *   "hop"), clears a finish reason the stream will resume past, adds earlier
 *   hops' usage to each chunk's, and decides after each hop whether to open
 *   another: from the latest token, or, when a resumed hop failed before
 *   saying anything, from the token it started with (at most three times in a
 *   row). A refused request (an `ApiError` before any chunk) and an aborted one
 *   (the call's time limit) end the call at once.
 *
 * Each request is a whole request: it carries the call's time limit afresh,
 * as each of the SDK's attempts did.
 */

import { GeminiApiError, GeminiResponse } from './gemini-response';

type Json = Record<string, any>;

/** The finish reason of a request that stopped at Gemini's per-request limit. */
const CONTINUATION = 'CONTINUATION';

/** Consecutive resumed hops that may fail without a new token before the stream gives up. */
const MAX_STREAM_RECONNECTS_WITHOUT_PROGRESS = 3;

/** A token is only acted on with no finish reason (a checkpoint) or `CONTINUATION`. */
function isResumableFinishReason(finishReason: unknown): boolean {
  return finishReason === undefined || finishReason === CONTINUATION;
}

/** The token to resume an answer from, or `undefined` when it is finished. */
export function continuationTokenOf(response: GeminiResponse): string | undefined {
  const candidate = response?.candidates?.[0];
  if (!candidate?.continuationToken) return undefined;
  return isResumableFinishReason(candidate.finishReason) ? candidate.continuationToken : undefined;
}

// ---------------------------------------------------------------------------
// Merging answers
// ---------------------------------------------------------------------------

/** Token counts summed per modality, in order of first appearance. */
function mergeModalityTokenCounts(previous: Json[], current: Json[]): Json[] {
  const counts = new Map<unknown, number>();
  const order: unknown[] = [];
  for (const item of [...previous, ...current]) {
    const modality = item.modality;
    if (!counts.has(modality)) {
      counts.set(modality, 0);
      order.push(modality);
    }
    counts.set(modality, (counts.get(modality) ?? 0) + (item.tokenCount ?? 0));
  }
  return order.map((modality) => ({ modality, tokenCount: counts.get(modality) ?? 0 }));
}

/** One safety rating per category, the latest hop's, in order of first appearance. */
function mergeSafetyRatings(previous: Json[], current: Json[]): Json[] {
  const byCategory = new Map<unknown, Json>();
  const order: unknown[] = [];
  for (const rating of [...previous, ...current]) {
    const category = rating.category;
    if (!byCategory.has(category)) order.push(category);
    byCategory.set(category, rating);
  }
  return order.map((category) => byCategory.get(category) as Json);
}

/**
 * A plain object (or a response): what the SDK merged field by field. A plain
 * object is recognised by its prototype chain rather than by comparing with
 * this realm's `Object.prototype`, so JSON parsed in another realm (`fetch`'s
 * `response.json()` under a test sandbox) still counts.
 */
function isMergeableObject(value: unknown): value is Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (value instanceof GeminiResponse) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

function isModalityTokenCountArray(fieldName: string, list: unknown[]): boolean {
  if (fieldName.endsWith('TokensDetails')) return true;
  return list.length > 0 && typeof list[0] === 'object' && list[0] !== null && 'modality' in (list[0] as Json);
}

/** Candidates merged by position. */
function mergeCandidates(previous: Json[], current: Json[]): Json[] {
  if (previous.length === 0) return current;
  if (current.length === 0) return previous.map((candidate) => mergeResponseObjects(candidate, {}, true, false));
  const merged: Json[] = [];
  const shared = Math.min(previous.length, current.length);
  for (let i = 0; i < shared; i++) merged.push(mergeResponseObjects(previous[i], current[i], true, false));
  if (previous.length > shared) merged.push(...previous.slice(shared));
  if (current.length > shared) merged.push(...current.slice(shared));
  return merged;
}

/** Usage summed field by field (a missing side gives the other). */
function mergeUsageMetadata(previous: Json | undefined, current: Json | undefined): Json | undefined {
  if (!current) return previous;
  if (!previous) return current;
  return mergeResponseObjects(previous, current, false, true);
}

/**
 * The later candidate's grounding supports, re-pointed past the earlier
 * candidate's parts (`segment.partIndex`) and grounding chunks
 * (`groundingChunkIndices`), without changing it.
 */
function shiftGroundingSupports(previous: Json, current: Json): Json {
  const grounding = current.groundingMetadata;
  const supports = grounding?.groundingSupports;
  if (!Array.isArray(supports) || supports.length === 0) return current;
  const partOffset = Array.isArray(previous.content?.parts) ? previous.content.parts.length : 0;
  const chunkOffset = Array.isArray(previous.groundingMetadata?.groundingChunks) ? previous.groundingMetadata.groundingChunks.length : 0;
  if (partOffset === 0 && chunkOffset === 0) return current;
  const shifted = supports.map((support: unknown) => {
    if (!support || typeof support !== 'object') return support;
    const next: Json = { ...(support as Json) };
    const indices = (support as Json).groundingChunkIndices;
    if (chunkOffset > 0 && Array.isArray(indices) && indices.length > 0) {
      next.groundingChunkIndices = indices.map((index: number) => index + chunkOffset);
    }
    const segment = (support as Json).segment;
    if (partOffset > 0 && segment && typeof segment === 'object') {
      next.segment = { ...segment, partIndex: (segment.partIndex ?? 0) + partOffset };
    }
    return next;
  });
  return { ...current, groundingMetadata: { ...grounding, groundingSupports: shifted } };
}

/**
 * Two hops' answers (or candidates, or usage blocks) as one: a candidate's
 * `continuationToken`, `finishReason` and `finishMessage` are the later's (or
 * none); candidates merge by position; usage is summed; otherwise a missing
 * side gives the other, counts add, modality counts add per modality, safety
 * ratings keep the latest per category, other lists join, plain objects merge
 * the same way, and anything else is the later value.
 */
function mergeResponseObjects(previous: Json, current: Json, isCandidate: boolean, isUsageMetadata: boolean): Json {
  if (isCandidate) current = shiftGroundingSupports(previous, current);
  const merged: Json = {};
  const keys = new Set([...Object.keys(previous), ...Object.keys(current)]);
  for (const fieldName of keys) {
    const before = previous[fieldName];
    const after = current[fieldName];
    if (isCandidate && (fieldName === 'continuationToken' || fieldName === 'finishReason' || fieldName === 'finishMessage')) {
      if (after !== undefined) merged[fieldName] = after;
      continue;
    }
    if (!isCandidate && !isUsageMetadata && fieldName === 'candidates' && Array.isArray(before)) {
      merged[fieldName] = mergeCandidates(before, Array.isArray(after) ? after : []);
      continue;
    }
    if (fieldName === 'usageMetadata') {
      const usage = mergeUsageMetadata(before, after);
      if (usage !== undefined) merged[fieldName] = usage;
      continue;
    }
    if (after === undefined || after === null) {
      if (before !== undefined) merged[fieldName] = before;
    } else if (before === undefined || before === null) {
      merged[fieldName] = after;
    } else if (
      typeof before === 'number' &&
      typeof after === 'number' &&
      (isUsageMetadata || fieldName === 'tokenCount' || fieldName.endsWith('TokenCount') || fieldName.endsWith('Count') || fieldName.endsWith('Sum'))
    ) {
      merged[fieldName] = before + after;
    } else if (Array.isArray(before) && Array.isArray(after)) {
      if (isModalityTokenCountArray(fieldName, before) || isModalityTokenCountArray(fieldName, after)) {
        merged[fieldName] = mergeModalityTokenCounts(before, after);
      } else if (fieldName === 'safetyRatings') {
        merged[fieldName] = mergeSafetyRatings(before, after);
      } else {
        merged[fieldName] = [...before, ...after];
      }
    } else if (isMergeableObject(before) && isMergeableObject(after)) {
      merged[fieldName] = mergeResponseObjects(before, after, false, fieldName === 'usageMetadata' || isUsageMetadata);
    } else {
      merged[fieldName] = after;
    }
  }
  return merged;
}

/** The answers of every hop of one `generateContent` call, as one answer. */
export function mergeContinuationResponses(responses: GeminiResponse[]): GeminiResponse {
  if (responses.length === 0) return new GeminiResponse();
  if (responses.length === 1) return responses[0];
  let merged: Json = responses[0];
  for (let i = 1; i < responses.length; i++) merged = mergeResponseObjects(merged, responses[i], false, false);
  return Object.assign(new GeminiResponse(), merged);
}

// ---------------------------------------------------------------------------
// Streaming
// ---------------------------------------------------------------------------

interface StreamHop {
  startToken?: string;
  token?: string;
  finishReason?: unknown;
  usage?: Json;
  hasPromptFeedback: boolean;
  hasYieldedContent: boolean;
  receivedAnyChunk: boolean;
}

function newHop(startToken: string | undefined): StreamHop {
  return { startToken, hasPromptFeedback: false, hasYieldedContent: false, receivedAnyChunk: false };
}

/**
 * The call's own limit (or another abort) ended a hop. Read by name, not by
 * `instanceof Error`: `fetch` rejects with a `DOMException`, which may come
 * from another realm.
 */
function isAborted(error: unknown): boolean {
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  return name === 'AbortError' || name === 'TimeoutError';
}

/**
 * The state of one streamed call across its hops. The caller drives it:
 *
 * ```ts
 * state.startHop() // the first request has no token
 * for (;;) {
 *   try { for await (const chunk of hop) yield state.observe(chunk) } catch (error) { hopError = { error } }
 *   if (!state.endHop(hopError)) return
 *   open the next hop with state.startHop()
 * }
 * ```
 */
export class StreamContinuation {
  private hop: StreamHop = newHop(undefined);
  private accumulatedUsage?: Json;
  private resumeToken?: string;
  private reconnectsWithoutProgress = 0;
  private lastError?: { error: unknown };

  /** Start a hop; returns the token to request it with (none for the first). */
  startHop(): string | undefined {
    this.hop = newHop(this.resumeToken);
    return this.resumeToken;
  }

  /**
   * Note one chunk and return the chunk to yield: its usage is the earlier
   * hops' plus this hop's latest, and a finish reason the stream will resume
   * past is cleared.
   */
  observe(chunk: GeminiResponse): GeminiResponse {
    const hop = this.hop;
    hop.receivedAnyChunk = true;
    if (chunk.promptFeedback !== undefined && chunk.promptFeedback !== null) {
      hop.hasPromptFeedback = true;
    }
    if (chunk.usageMetadata) {
      if (this.accumulatedUsage) {
        const merged = mergeUsageMetadata(this.accumulatedUsage, chunk.usageMetadata);
        chunk = Object.assign(new GeminiResponse(), chunk, { usageMetadata: merged });
        hop.usage = merged;
      } else {
        hop.usage = chunk.usageMetadata;
      }
    }
    const candidate = chunk.candidates?.[0];
    if (candidate) {
      if (candidate.content?.parts && candidate.content.parts.length > 0) {
        hop.hasYieldedContent = true;
      }
      if (candidate.finishReason !== undefined) {
        hop.finishReason = candidate.finishReason;
      }
      if (candidate.continuationToken) {
        hop.token = candidate.continuationToken;
      } else if (candidate.finishReason !== undefined && !isResumableFinishReason(candidate.finishReason)) {
        hop.token = undefined;
      }
      if (candidate.finishReason !== undefined && this.canResume(hop.token, candidate.finishReason, false)) {
        candidate.finishReason = undefined;
      }
    }
    return chunk;
  }

  /**
   * End the hop (`hopError` wraps what it threw, if anything). Returns
   * whether to open another; throws the hop's error when the call ends on it,
   * or the latest failure since the stream last made progress when it gives
   * up without a finish reason.
   */
  endHop(hopError?: { error: unknown }): boolean {
    const hop = this.hop;
    if (hop.usage) this.accumulatedUsage = hop.usage;
    if (hopError && (isAborted(hopError.error) || (hopError.error instanceof GeminiApiError && !hop.receivedAnyChunk))) {
      throw hopError.error;
    }
    const madeProgress = hop.hasYieldedContent || (Boolean(hop.token) && hop.token !== hop.startToken);
    if (hopError) {
      this.lastError = hopError;
    } else if (madeProgress) {
      this.lastError = undefined;
    }
    [this.resumeToken, this.reconnectsWithoutProgress] = this.nextResumeToken();
    if (this.canResume(this.resumeToken, hop.finishReason, hop.hasPromptFeedback)) {
      return true;
    }
    if (hopError) throw hopError.error;
    const gaveUp = hop.finishReason === undefined && !hop.hasPromptFeedback;
    if (gaveUp && this.lastError) throw this.lastError.error;
    return false;
  }

  private canResume(token: string | undefined, finishReason: unknown, hasPromptFeedback: boolean): boolean {
    return !hasPromptFeedback && Boolean(token) && isResumableFinishReason(finishReason);
  }

  /** `[token to resume from, or undefined to stop; the reconnect count]`. */
  private nextResumeToken(): [string | undefined, number] {
    const hop = this.hop;
    const reconnects = this.reconnectsWithoutProgress;
    if (hop.finishReason !== undefined || hop.hasPromptFeedback) {
      if (hop.finishReason === CONTINUATION && !hop.hasPromptFeedback && hop.token && hop.token !== hop.startToken) {
        return [hop.token, 0];
      }
      return [undefined, 0];
    }
    if (hop.token && hop.token !== hop.startToken) return [hop.token, 0];
    if (hop.hasYieldedContent || reconnects >= MAX_STREAM_RECONNECTS_WITHOUT_PROGRESS) return [undefined, reconnects];
    return [hop.startToken, reconnects + 1];
  }
}
