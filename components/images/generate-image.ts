'use client'

/**
 * The generate call as a React mutation. The call itself, its stage side
 * channel, the failure record, keeping chosen pictures and the caret-aware
 * placeholder insert are `lib/ui/image-generation/requests.ts`, where the
 * Angular UI can read them too; they are re-exported here.
 *
 * @module components/images/generate-image
 */

import { useMutation } from '@tanstack/react-query'
import { requestImageGeneration, type GenerateImageInput } from '@/lib/ui/image-generation/requests'

export {
  generationFailureOf,
  insertAtCursor,
  keepGeneratedImages,
  readGenerateProgress,
  requestImageGeneration,
} from '@/lib/ui/image-generation/requests'
export type {
  GeneratedImageFile,
  GenerateImageInput,
  GenerateImageResponse,
  GenerateProgressEvent,
  KeptPictureGroup,
} from '@/lib/ui/image-generation/requests'

/** `requestImageGeneration` as a mutation, for a surface that tracks one call. */
export function useGenerateImage(profileId: string | null) {
  return useMutation({
    mutationFn: (input: GenerateImageInput) => requestImageGeneration(profileId ?? '', input),
  })
}
