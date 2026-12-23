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
import { clientUuid } from '@/lib/utils/client-uuid'
import {
  generationFailureOf,
  readGenerateProgress,
  requestImageGeneration,
  type KeptPictureGroup,
} from '@/components/images/generate-image'
import {
  answeredChange,
  attemptInput,
  changeAttempt,
  chosenPictureGroups,
  refusedChange,
  stageChange,
  startedAttempt,
  toggledSelection,
  type GenerationAttempt,
  type GenerationRequest,
} from '@/lib/ui/image-generation/attempts'

export type { AttemptStatus, GenerationAttempt, GenerationRequest } from '@/lib/ui/image-generation/attempts'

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
    setAttempts((prev) => changeAttempt(prev, id, update))
  }, [])

  const generate = useCallback(async (request: GenerationRequest) => {
    const id = clientUuid()
    const now = Date.now()
    setAttempts((prev) => [startedAttempt(request, id, now), ...prev])

    // The reader opens before the POST, so the first stage is not missed.
    const controller = new AbortController()
    readers.current.add(controller)
    void readGenerateProgress(id, controller.signal, (event) => {
      const reachedAt = Date.now()
      patch(id, (attempt) => stageChange(attempt, event, reachedAt))
    })

    try {
      const response = await requestImageGeneration(request.profileId, attemptInput(request, id))
      const endedAt = Date.now()
      patch(id, (attempt) => answeredChange(attempt, response, endedAt))
    } catch (error) {
      const failure = generationFailureOf(error)
      const endedAt = Date.now()
      patch(id, (attempt) => refusedChange(attempt, error, failure, endedAt))
    } finally {
      controller.abort()
      readers.current.delete(controller)
    }
  }, [patch])

  const toggleSelected = useCallback((imageId: string) => {
    setSelected((prev) => toggledSelection(prev, imageId))
  }, [])

  const clearSelection = useCallback(() => setSelected(new Set()), [])

  const chosenGroups = useCallback(
    (): KeptPictureGroup[] => chosenPictureGroups(attempts, selected),
    [attempts, selected],
  )

  const isRunning = useMemo(() => attempts.some((attempt) => attempt.status === 'running'), [attempts])

  return { attempts, isRunning, generate, selected, toggleSelected, clearSelection, chosenGroups }
}
