'use client'

/**
 * A generating session (#593, #595): every press of Generate becomes an
 * attempt, kept for as long as the surface is open, newest first. An attempt
 * records what was asked (profile, options, prompt, "Use the scene"), its
 * live stage while it runs (from the progress side channel), and how it
 * ended: the pictures and the prompt actually sent, or the failure record the
 * server answered. Pictures can be ticked, to be kept.
 *
 * @module components/images/generator/use-generation-session
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { apiErrorMessage } from '@/lib/query/fetcher'
import { clientUuid } from '@/lib/utils/client-uuid'
import {
  generationFailureOf,
  readGenerateProgress,
  requestImageGeneration,
  type GeneratedImageFile,
  type KeptPictureGroup,
} from '@/components/images/generate-image'
import {
  IMAGE_GENERATION_STAGE_LABELS,
  type ImageGenerationFailure,
  type ImageGenerationStage,
} from '@/lib/image-gen/generation-record'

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
  /** The prompt actually sent: expanded, or crafted from the scene. */
  sentPrompt?: string
  /** The profile that answered, when the Concierge rerouted to another. */
  answeredBy?: { profileName?: string; provider?: string; model?: string }
  durationMs?: number
  /** On failure: the sentence and the record. */
  error?: string
  failure?: ImageGenerationFailure | null
}

export interface GenerationSession {
  attempts: GenerationAttempt[]
  /** True while an attempt is running. */
  isRunning: boolean
  generate(request: GenerationRequest): Promise<void>
  /** The ids of the pictures ticked. */
  selected: ReadonlySet<string>
  toggleSelected(imageId: string): void
  clearSelection(): void
  /** The ticked pictures, grouped by the attempt (and so the prompt) they came from. */
  chosenGroups(): KeptPictureGroup[]
}

/**
 * The state of one surface's session. A surface that is closed and opened
 * again starts a new one; the pictures of the old one are already stored.
 */
export function useGenerationSession(): GenerationSession {
  const [attempts, setAttempts] = useState<GenerationAttempt[]>([])
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  // Readers still open when the surface goes away are closed with it.
  const readers = useRef(new Set<AbortController>())
  useEffect(() => {
    const open = readers.current
    return () => {
      for (const controller of open) controller.abort()
      open.clear()
    }
  }, [])

  const patch = useCallback((id: string, update: (attempt: GenerationAttempt) => Partial<GenerationAttempt>) => {
    setAttempts((prev) => prev.map((attempt) => (attempt.id === id ? { ...attempt, ...update(attempt) } : attempt)))
  }, [])

  const generate = useCallback(async (request: GenerationRequest) => {
    const id = clientUuid()
    const now = Date.now()
    setAttempts((prev) => [{
      ...request,
      id,
      startedAt: now,
      status: 'running',
      stage: 'preparing',
      stageLabel: IMAGE_GENERATION_STAGE_LABELS.preparing,
      stageStartedAt: now,
    }, ...prev])

    // The reader opens before the POST, so the first stage is not missed.
    const controller = new AbortController()
    readers.current.add(controller)
    void readGenerateProgress(id, controller.signal, (event) => {
      if (event.kind !== 'stage') return
      patch(id, (attempt) => (attempt.status === 'running'
        ? { stage: event.stage, stageLabel: event.label, stageStartedAt: Date.now() }
        : {}))
    })

    try {
      const response = await requestImageGeneration(request.profileId, {
        prompt: request.prompt,
        count: request.count,
        chatId: request.chatId,
        parameters: request.options,
        useScene: request.useScene,
        // The dialog's pictures are the chat's only once kept.
        fileForChat: request.chatId ? false : undefined,
        progressId: id,
      })
      const images = response.data ?? []
      const metadata = response.metadata ?? {}
      const rerouted = Boolean(metadata.profileName && metadata.profileName !== request.profileName)
      patch(id, () => (images.length > 0
        ? {
            status: 'succeeded' as const,
            images,
            sentPrompt: response.expandedPrompt,
            durationMs: metadata.durationMs ?? Date.now() - now,
            ...(rerouted ? { answeredBy: { profileName: metadata.profileName, provider: metadata.provider, model: metadata.model } } : {}),
          }
        : {
            status: 'failed' as const,
            error: 'The provider answered with no pictures.',
            durationMs: metadata.durationMs ?? Date.now() - now,
          }))
    } catch (error) {
      const failure = generationFailureOf(error)
      patch(id, (attempt) => ({
        status: 'failed' as const,
        error: apiErrorMessage(error, 'The picture could not be generated'),
        failure,
        stage: failure?.stage ?? attempt.stage,
        stageLabel: failure ? IMAGE_GENERATION_STAGE_LABELS[failure.stage] : attempt.stageLabel,
        durationMs: failure?.durationMs ?? Date.now() - now,
      }))
    } finally {
      controller.abort()
      readers.current.delete(controller)
    }
  }, [patch])

  const toggleSelected = useCallback((imageId: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(imageId)) next.delete(imageId)
      else next.add(imageId)
      return next
    })
  }, [])

  const clearSelection = useCallback(() => setSelected(new Set()), [])

  const chosenGroups = useCallback((): KeptPictureGroup[] => {
    // Oldest attempt first, so the transcript reads in the order they were made.
    return [...attempts].reverse()
      .map((attempt) => ({
        prompt: attempt.sentPrompt || attempt.prompt,
        images: (attempt.images ?? []).filter((image) => selected.has(image.id)),
      }))
      .filter((group) => group.images.length > 0)
  }, [attempts, selected])

  const isRunning = useMemo(() => attempts.some((attempt) => attempt.status === 'running'), [attempts])

  return { attempts, isRunning, generate, selected, toggleSelected, clearSelection, chosenGroups }
}
