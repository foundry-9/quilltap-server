/**
 * The attempts of a generating session (#593, #595): what one press of Generate
 * asked for, how it went, and the steps from one to the other. Pure: the
 * session holds the list and calls these.
 *
 * @module lib/ui/image-generation/attempts
 */

import { apiErrorMessage } from '@/lib/query/fetcher'
import {
  IMAGE_GENERATION_STAGE_LABELS,
  type ImageGenerationFailure,
  type ImageGenerationStage,
} from '@/lib/image-gen/generation-record'
import type {
  GeneratedImageFile,
  GenerateImageInput,
  GenerateImageResponse,
  GenerateProgressEvent,
  KeptPictureGroup,
} from './requests'

/** What a press of Generate asked for. */
export interface GenerationRequest {
  profileId: string
  profileName: string
  provider: string
  model: string
  prompt: string
  count: number
  /** The options changed from the profile's, as sent (#592). */
  options: Record<string, unknown>
  useScene: boolean
  chatId?: string
}

export type AttemptStatus = 'running' | 'succeeded' | 'failed'

/** One press of Generate and how it went. */
export interface GenerationAttempt extends GenerationRequest {
  id: string
  startedAt: number
  status: AttemptStatus
  /** The stage reached, while running (and the last one seen, after). */
  stage: ImageGenerationStage
  stageLabel: string
  /** When the current stage began, for its elapsed time. */
  stageStartedAt: number
  /** On success: the pictures. */
  images?: GeneratedImageFile[]
  /** On success: how many more came back empty or could not be stored; absent when none. */
  failed?: number
  /** The prompt actually sent: expanded, or crafted from the scene. */
  sentPrompt?: string
  /** The profile that answered, when the Concierge rerouted to another. */
  answeredBy?: { profileName?: string; provider?: string; model?: string }
  durationMs?: number
  /** On failure: the sentence and the record. */
  error?: string
  failure?: ImageGenerationFailure | null
}

/** A press of Generate as it starts. */
export function startedAttempt(request: GenerationRequest, id: string, now: number): GenerationAttempt {
  return {
    ...request,
    id,
    startedAt: now,
    status: 'running',
    stage: 'preparing',
    stageLabel: IMAGE_GENERATION_STAGE_LABELS.preparing,
    stageStartedAt: now,
  }
}

/** What an attempt sends: the request, keyed to its stage side channel. */
export function attemptInput(request: GenerationRequest, id: string): GenerateImageInput {
  return {
    prompt: request.prompt,
    count: request.count,
    chatId: request.chatId,
    parameters: request.options,
    useScene: request.useScene,
    // The dialog's pictures are the chat's only once kept.
    fileForChat: request.chatId ? false : undefined,
    progressId: id,
  }
}

/** What a side-channel event changes: the live stage, while the attempt runs. */
export function stageChange(
  attempt: GenerationAttempt,
  event: GenerateProgressEvent,
  now: number,
): Partial<GenerationAttempt> {
  return event.kind === 'stage' && attempt.status === 'running'
    ? { stage: event.stage, stageLabel: event.label, stageStartedAt: now }
    : {}
}

/** How an answered attempt ended: its pictures, or a failure when there were none. */
export function answeredChange(
  attempt: GenerationAttempt,
  response: GenerateImageResponse,
  now: number,
): Partial<GenerationAttempt> {
  const images = response.data ?? []
  const metadata = response.metadata ?? {}
  const durationMs = metadata.durationMs ?? now - attempt.startedAt
  if (images.length === 0) {
    return { status: 'failed', error: 'The provider answered with no pictures.', durationMs }
  }
  const rerouted = Boolean(metadata.profileName && metadata.profileName !== attempt.profileName)
  return {
    status: 'succeeded',
    images,
    ...(response.failed ? { failed: response.failed } : {}),
    sentPrompt: response.expandedPrompt,
    durationMs,
    ...(rerouted ? { answeredBy: { profileName: metadata.profileName, provider: metadata.provider, model: metadata.model } } : {}),
  }
}

/** How a refused attempt ended: the sentence, and the record the server answered. */
export function refusedChange(
  attempt: GenerationAttempt,
  error: unknown,
  failure: ImageGenerationFailure | null,
  now: number,
): Partial<GenerationAttempt> {
  return {
    status: 'failed',
    error: apiErrorMessage(error, 'The picture could not be generated'),
    failure,
    stage: failure?.stage ?? attempt.stage,
    stageLabel: failure ? IMAGE_GENERATION_STAGE_LABELS[failure.stage] : attempt.stageLabel,
    durationMs: failure?.durationMs ?? now - attempt.startedAt,
  }
}

/** The list with one attempt changed. */
export function changeAttempt(
  attempts: readonly GenerationAttempt[],
  id: string,
  change: (attempt: GenerationAttempt) => Partial<GenerationAttempt>,
): GenerationAttempt[] {
  return attempts.map((attempt) => (attempt.id === id ? { ...attempt, ...change(attempt) } : attempt))
}

/** A set of ticked ids with one id's tick turned. */
export function toggledSelection(selected: ReadonlySet<string>, imageId: string): ReadonlySet<string> {
  const next = new Set(selected)
  if (next.has(imageId)) next.delete(imageId)
  else next.add(imageId)
  return next
}

/** The ticked pictures, grouped by the attempt (and so the prompt) they came from. */
export function chosenPictureGroups(
  attempts: readonly GenerationAttempt[],
  selected: ReadonlySet<string>,
): KeptPictureGroup[] {
  // Oldest attempt first, so the transcript reads in the order they were made.
  return [...attempts].reverse()
    .map((attempt) => ({
      prompt: attempt.sentPrompt || attempt.prompt,
      images: (attempt.images ?? []).filter((image) => selected.has(image.id)),
    }))
    .filter((group) => group.images.length > 0)
}

/** "4.2 s", "1 min 12 s". */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, ms) / 1000
  if (seconds < 10) return `${seconds.toFixed(1)} s`
  // Rounded before it is split, so 119.6 s is "2 min 0 s" and not "1 min 60 s".
  const whole = Math.round(seconds)
  return whole < 60 ? `${whole} s` : `${Math.floor(whole / 60)} min ${whole % 60} s`
}

/** One changed option's value, as its badge shows it. */
export function optionText(value: unknown): string {
  if (value === null) return '(cleared)'
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}
