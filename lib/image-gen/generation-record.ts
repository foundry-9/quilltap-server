/**
 * The record of one press of Generate (#595): the stages a generation passes
 * through, and how a failed one is described.
 *
 * The server reports the stage it has reached on the operation-progress bus
 * (`kind: 'stage'` events, keyed by the request's `progressId`) and answers a
 * failure with an {@link ImageGenerationFailure} beside the error sentence;
 * the Generate Image dialog and the home page generator show both in their
 * attempt log. Pure: imported by the server and the browser alike.
 *
 * @module image-gen/generation-record
 */

/** Where a generation is, in the order it gets there. */
export type ImageGenerationStage =
  /** Loading the profile and its key, and the Concierge's look at the prompt. */
  | 'preparing'
  /** "Use the scene": reading who is there, what each wears and where they are. */
  | 'reading-scene'
  /** Resolving `{{placeholders}}` into the appearances they name. */
  | 'expanding'
  /** The prompt crafter writing the prompt that is sent. */
  | 'crafting'
  /** Waiting on the image provider. */
  | 'painting'
  /** Storing the pictures. */
  | 'saving'

/** The words the attempt log shows for each stage. */
export const IMAGE_GENERATION_STAGE_LABELS: Readonly<Record<ImageGenerationStage, string>> = Object.freeze({
  preparing: 'Checking the profile',
  'reading-scene': 'Reading the scene',
  expanding: 'Expanding placeholders',
  crafting: 'Crafting the prompt',
  painting: 'Waiting on the provider',
  saving: 'Saving the pictures',
})

/** A stage event on the progress bus. */
export interface ImageGenerationStageEvent {
  kind: 'stage'
  stage: ImageGenerationStage
  label: string
  ts: number
}

/** What kind of failure it was, for the words and the icon. */
export type ImageFailureKind =
  /** The provider did not answer within the call's budget. */
  | 'timeout'
  /** The provider could not be reached at all (a network problem). */
  | 'unreachable'
  /** The provider declined on moderation grounds (the Concierge's verdict). */
  | 'refused'
  /** The provider rejected the request: often an option the model does not take. */
  | 'rejected-request'
  /** The provider refused the key. */
  | 'bad-key'
  /** The provider is limiting requests. */
  | 'rate-limited'
  /** The provider failed on its own side. */
  | 'provider-error'
  /** The profile has no usable key. */
  | 'no-key'
  /** The profile is gone, or its provider is not installed. */
  | 'profile-unavailable'
  /** The request itself was not usable (an empty prompt, "Use the scene" without a chat). */
  | 'invalid-request'
  /** No prompt could be crafted (no crafter, or it declined). */
  | 'no-prompt'
  /** The pictures were made but could not be stored. */
  | 'storage'
  /** Anything else. */
  | 'unknown'

/** How one failed generation ended, answered beside the error sentence. */
export interface ImageGenerationFailure {
  /** The stage it failed at. */
  stage: ImageGenerationStage
  kind: ImageFailureKind
  /** One plain sentence saying what happened. */
  summary: string
  /** The provider's (or the step's) own message, as it was thrown. */
  detail?: string
  /** From the press of Generate to the failure. */
  durationMs: number
  /** Image profiles tried: more than one when the Concierge rerouted a refusal. */
  profilesTried: number
}

/** What a model is told of the pictures of its call that were lost. */
export function lostPicturesNote(failed: number): string {
  return `${failed} more picture${failed === 1 ? '' : 's'} came back empty or could not be saved.`
}

/** A `generate_image` call's result as the model reads it: how many pictures, and how many were lost. */
export function generatedPicturesText(stored: number, failed: number): string {
  return `Generated ${stored} image(s)${failed > 0 ? `. ${lostPicturesNote(failed)}` : ''}`
}

/** What a person is told of the pictures that were lost beside the ones on show. */
export function lostPicturesNotice(failed: number): string {
  return failed === 1
    ? 'One further picture was lost on the way from the easel: it arrived blank, or could not be put away.'
    : `${failed} further pictures were lost on the way from the easel: they arrived blank, or could not be put away.`
}

/** The plain sentence for each kind of failure. */
export const IMAGE_FAILURE_SUMMARIES: Readonly<Record<ImageFailureKind, string>> = Object.freeze({
  timeout: 'The provider did not answer in time.',
  unreachable: 'The provider could not be reached; the connection failed before it answered.',
  refused: 'The provider declined the picture on moderation grounds.',
  'rejected-request': 'The provider rejected the request; an option may not suit this model.',
  'bad-key': 'The provider refused the API key.',
  'rate-limited': 'The provider is limiting requests; try again shortly.',
  'provider-error': 'The provider failed on its own side.',
  'no-key': 'The image profile has no usable API key.',
  'profile-unavailable': 'The image profile or its provider is not available.',
  'invalid-request': 'The request could not be used.',
  'no-prompt': 'No prompt could be crafted for the picture.',
  storage: 'The pictures were made but could not be stored.',
  unknown: 'Something unexpected went wrong.',
})
