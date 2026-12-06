'use client'

import { queryKeys } from '@/lib/query/keys'
import { CharacterGenerationSettingsSchema } from '@/lib/schemas/settings.types'
import { BoundedNumberInstanceSetting } from './components/BoundedNumberInstanceSetting'

// The server's own default and bounds (`CharacterGenerationSettingsSchema`).
const DEFAULT_PARALLEL_CALLS = CharacterGenerationSettingsSchema.parse({}).maxParallelCalls
const PARALLEL_CALLS = CharacterGenerationSettingsSchema.shape.maxParallelCalls.unwrap()
const MIN_CALLS = PARALLEL_CALLS.minValue ?? 1
const MAX_CALLS = PARALLEL_CALLS.maxValue ?? undefined

/**
 * The instance-wide cap on how many model calls the character generators make
 * at once (`instance_settings['characterGeneration']`). Read at the start of
 * each AI Wizard run, each Refine from Memories and Instructions run and each
 * Summon From Lore run. Global only — there is no per-character or per-profile control.
 */
export function CharacterGenerationSettings() {
  return (
    <BoundedNumberInstanceSetting
      queryKey={queryKeys.settings.characterGeneration}
      url="/api/v1/settings/character-generation"
      field="maxParallelCalls"
      defaultValue={DEFAULT_PARALLEL_CALLS}
      min={MIN_CALLS}
      max={MAX_CALLS}
      loadFailureMessage="Failed to load character-generation settings"
      saveFailureMessage="Failed to save character-generation settings"
      successToast="Parallel calls saved"
      inputId="character-generation-parallel-calls"
      loadingText={<>Loading character-generation settings&hellip;</>}
      intro={
        <>
          When Aurora sets the AI Wizard to drafting a character, refines one from memories and
          instructions, or summons one from lore, the work is a long queue of separate errands to
          the model — one for each field, each scenario, each system prompt, the wardrobe, and so
          forth. None of them waits upon another&rsquo;s
          answer, so several may be dispatched at once and the whole affair concluded a good deal
          sooner. This dial sets how many are abroad at any one moment.
        </>
      }
      label={<>Send the model at most</>}
      unit="calls at a time"
      footnote={
        <>
          <strong>A word of caution:</strong> raising this does no good against many local models.
          A model running on your own machine (Ollama, LM Studio and their kin) generally attends
          to one request at a time, so extra calls merely wait in its queue — or slow one another
          down. A hosted provider with strict rate limits may also refuse a crowd; if a run begins
          losing passes to errors, turn this down. Set it to 1 to have the calls made strictly one
          after another.
        </>
      }
    />
  )
}
