'use client'

import { queryKeys } from '@/lib/query/keys'
import { ChatParallelCallsSettingsSchema } from '@/lib/schemas/settings.types'
import { BoundedNumberInstanceSetting } from './components/BoundedNumberInstanceSetting'

// The server's own default and bounds (`ChatParallelCallsSettingsSchema`).
const DEFAULT_PARALLEL_CALLS = ChatParallelCallsSettingsSchema.parse({}).maxParallelCalls
const PARALLEL_CALLS = ChatParallelCallsSettingsSchema.shape.maxParallelCalls.unwrap()
const MIN_CALLS = PARALLEL_CALLS.minValue ?? 1
const MAX_CALLS = PARALLEL_CALLS.maxValue ?? undefined

/**
 * The instance-wide cap on how many calls a chat makes at once where they do
 * not read one another's answers (`instance_settings['chatParallelCalls']`):
 * a response's read-only tool calls, memory extraction's model calls, and the
 * memory passes and title after a summary fold. Read once per unit of work.
 * Global only — there is no per-chat or per-profile control. Separate from the
 * Character Generation card's cap.
 */
export function ChatParallelCallsSettings() {
  return (
    <BoundedNumberInstanceSetting
      queryKey={queryKeys.settings.chatParallelCalls}
      url="/api/v1/settings/chat-parallel-calls"
      field="maxParallelCalls"
      defaultValue={DEFAULT_PARALLEL_CALLS}
      min={MIN_CALLS}
      max={MAX_CALLS}
      loadFailureMessage="Failed to load parallel-call settings"
      saveFailureMessage="Failed to save parallel-call settings"
      successToast="Parallel calls saved"
      inputId="chat-parallel-calls"
      loadingText={<>Loading parallel-call settings&hellip;</>}
      intro={
        <>
          In the course of a conversation the house runs a number of small errands that have no
          need to wait upon one another: the several things a character looks up in a single
          breath, the notes taken for each person&rsquo;s memory once a turn has closed, and the
          tidying that follows a fresh summary. This dial sets how many such errands may be abroad
          at once. The characters themselves still speak strictly in turn; nothing here hurries
          one of them past another.
        </>
      }
      label={<>Run at most</>}
      unit="calls at a time"
      footnote={
        <>
          <strong>A word of caution:</strong> a model running on your own machine (Ollama, LM
          Studio and their kin) generally attends to one request at a time, so extra calls merely
          wait in its queue, or slow one another down; for such a model, set this to 1. A hosted
          provider with strict rate limits may also refuse a crowd; if memories begin to go
          missing to rate-limit errors, turn this down. This is a separate dial from Character
          Generation, which paces the long batches Aurora sends when building a character.
        </>
      }
    />
  )
}
