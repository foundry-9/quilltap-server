'use client'

/**
 * The pieces every "type a prompt, get a picture" surface shares: the one
 * generate call through an image profile, its stage side channel, the
 * failure record a refused call answers, keeping chosen pictures for a chat,
 * and the caret-aware placeholder insert behind the `{{me}}` / `{{Name}}`
 * buttons.
 *
 * The request (trimmed prompt, the route, the error sentence) is decided here
 * once; `ImageGenerator` is the surface both the home page and the Salon's
 * dialog draw.
 *
 * @module components/images/generate-image
 */

import { useMutation } from '@tanstack/react-query'
import { ApiFetchError, apiFetch } from '@/lib/query/fetcher'
import { splitSseBuffer } from '@/components/agent-stream/parse-agent-stream'
import type { ImageGenerationFailure, ImageGenerationStageEvent } from '@/lib/image-gen/generation-record'

/** One picture as `POST /api/v1/image-profiles/{id}?action=generate` returns it. */
export interface GeneratedImageFile {
  id: string
  filename: string
  filepath: string
  mimeType: string
  generationPrompt?: string
  generationRevisedPrompt?: string
  revisedPrompt?: string
  width?: number
  height?: number
}

export interface GenerateImageResponse {
  success?: boolean
  data?: GeneratedImageFile[]
  /** The prompt actually sent: after `{{placeholder}}` expansion, or crafted from the scene. */
  expandedPrompt?: string
  metadata?: {
    provider?: string
    model?: string
    /** The profile that answered: the Concierge's understudy after a reroute. */
    profileName?: string
    durationMs?: number
    routeTrail?: unknown[]
  }
}

export interface GenerateImageInput {
  prompt: string
  count: number
  /** The conversation whose cast `{{me}}` / `{{char}}` resolve against. */
  chatId?: string
  /** This call's options over the profile's stored ones (#592); `null` clears one. */
  parameters?: Record<string, unknown>
  /** False: the pictures are not filed for the chat until kept (#593). */
  fileForChat?: boolean
  /** "Use the scene" (#594): the prompt is the brief for a picture built from the chat's scene. */
  useScene?: boolean
  /** Correlates the stage events on the progress side channel (#595). */
  progressId?: string
}

/** The JSON body the generate call sends. */
function generateBody(input: GenerateImageInput): string {
  const { prompt, count, chatId, parameters, fileForChat, useScene, progressId } = input
  return JSON.stringify({
    prompt: prompt.trim(),
    count,
    ...(chatId ? { chatId } : {}),
    ...(parameters && Object.keys(parameters).length > 0 ? { parameters } : {}),
    ...(fileForChat === false ? { fileForChat: false } : {}),
    ...(useScene ? { useScene: true } : {}),
    ...(progressId ? { progressId } : {}),
  })
}

/**
 * Generate through one image profile. The prompt is trimmed here, so every
 * surface sends the same text for the same typing. Failures reject with an
 * `ApiFetchError`; callers read its sentence with `apiErrorMessage` and its
 * record with `generationFailureOf`.
 */
export function requestImageGeneration(profileId: string, input: GenerateImageInput): Promise<GenerateImageResponse> {
  return apiFetch<GenerateImageResponse>(`/api/v1/image-profiles/${profileId}?action=generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: generateBody(input),
  })
}

/** `requestImageGeneration` as a mutation, for a surface that tracks one call. */
export function useGenerateImage(profileId: string | null) {
  return useMutation({
    mutationFn: (input: GenerateImageInput) => requestImageGeneration(profileId ?? '', input),
  })
}

/** The failure record a refused generate call answered (#595), if it carried one. */
export function generationFailureOf(error: unknown): ImageGenerationFailure | null {
  if (!(error instanceof ApiFetchError)) return null
  const info = error.info as { failure?: ImageGenerationFailure } | undefined
  return info?.failure && typeof info.failure === 'object' ? info.failure : null
}

/** A stage event, or the terminal `done` / `error`, as the side channel sends it. */
export type GenerateProgressEvent =
  | ImageGenerationStageEvent
  | { kind: 'done'; ts: number }
  | { kind: 'error'; message: string; ts: number }

/**
 * Read a generation's stages over its side channel (SSE) until it closes.
 * Open it BEFORE the POST, so the first stage cannot be missed. The POST's
 * own answer is what settles the attempt; this only feeds the live stage,
 * so every failure here is swallowed.
 */
export async function readGenerateProgress(
  progressId: string,
  signal: AbortSignal,
  onEvent: (event: GenerateProgressEvent) => void,
): Promise<void> {
  try {
    const res = await fetch(
      `/api/v1/image-profiles?action=generate-progress&id=${encodeURIComponent(progressId)}`,
      { signal, headers: { Accept: 'text/event-stream' } },
    )
    if (!res.ok || !res.body) return

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const { lines, rest } = splitSseBuffer(buffer, decoder.decode(value, { stream: true }))
      buffer = rest
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue
        const raw = line.slice(6).trim()
        if (!raw) continue
        try {
          onEvent(JSON.parse(raw) as GenerateProgressEvent)
        } catch {
          // A malformed frame is skipped.
        }
      }
    }
  } catch {
    // Aborted (the attempt settled) or a transient network error.
  }
}

/** Pictures chosen from one attempt, with the prompt they were made from. */
export interface KeptPictureGroup {
  prompt: string
  images: GeneratedImageFile[]
}

/**
 * File chosen pictures for a chat and enter them in its transcript as the
 * user's `generate_image` result (#593):
 * `POST /api/v1/chats/{id}?action=keep-generated-images`.
 */
export function keepGeneratedImages(chatId: string, group: KeptPictureGroup) {
  return apiFetch<{ success: boolean; images: string[] }>(`/api/v1/chats/${chatId}?action=keep-generated-images`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt: group.prompt,
      images: group.images.map((image) => ({ id: image.id, filename: image.filename })),
    }),
  })
}

/**
 * Insert `{{text}}` at the textarea's caret (replacing any selection), put the
 * caret after it, and return the new value for the caller's state.
 */
export function insertAtCursor(textarea: HTMLTextAreaElement, text: string): string {
  const value = textarea.value
  const start = textarea.selectionStart
  const end = textarea.selectionEnd
  const placeholder = `{{${text}}}`
  const next = value.substring(0, start) + placeholder + value.substring(end)

  // After React has written the new value back into the textarea.
  setTimeout(() => {
    textarea.focus()
    const caret = start + placeholder.length
    textarea.setSelectionRange(caret, caret)
  }, 0)

  return next
}
