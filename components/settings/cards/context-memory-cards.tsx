'use client'

/**
 * Card bodies for the Context & Memory group.
 *
 * @module components/settings/cards/context-memory-cards
 */

import { ContextCompressionSettingsComponent } from '@/components/settings/chat-settings/ContextCompressionSettings'
import { MemoryCascadeSettings } from '@/components/settings/chat-settings/MemoryCascadeSettings'
import { DataRetentionSettings } from '@/components/settings/chat-settings/DataRetentionSettings'
import { HistorySettings } from '@/components/settings/history/HistorySettings'
import { BoundedNumberInstanceSetting } from '@/components/settings/chat-settings/components/BoundedNumberInstanceSetting'
import { queryKeys } from '@/lib/query/keys'
import { CharacterLogSettingsSchema } from '@/lib/schemas/settings.types'
import { WithChatSettings } from './with-chat-settings'

export { MemoryMaintenanceCard } from '@/components/tools/memory-maintenance-card'
export { MemoryExtractionGrainCard } from '@/components/tools/memory-extraction-grain-card'
export { MemoryRecallCard } from '@/components/tools/memory-recall-card'
export { MemoryBackfillCard } from '@/components/tools/memory-backfill-card'
export { MemoryRegenerateCard } from '@/components/tools/memory-regenerate-card'
export { ConversationSummaryRegenerateCard } from '@/components/tools/conversation-summary-regenerate-card'

export function ContextCompressionCard() {
  return (
    <WithChatSettings>
      {({ settings, saving, handleContextCompressionUpdate }) => (
        <ContextCompressionSettingsComponent settings={settings} saving={saving} onUpdate={handleContextCompressionUpdate} />
      )}
    </WithChatSettings>
  )
}

export function MemoryCascadeCard() {
  return (
    <WithChatSettings>
      {({ settings, saving, handleMemoryCascadeUpdate }) => (
        <MemoryCascadeSettings settings={settings} saving={saving} onUpdate={handleMemoryCascadeUpdate} />
      )}
    </WithChatSettings>
  )
}

export function RunningHistoryCard() {
  return <HistorySettings />
}

export function DataRetentionCard() {
  return <DataRetentionSettings />
}

// The server's own default and bounds (`CharacterLogSettingsSchema`).
const DEFAULT_LOG_RETENTION_DAYS = CharacterLogSettingsSchema.parse({}).retentionDays
const LOG_RETENTION_DAYS = CharacterLogSettingsSchema.shape.retentionDays.unwrap()
const MIN_LOG_RETENTION_DAYS = LOG_RETENTION_DAYS.minValue ?? 0
const MAX_LOG_RETENTION_DAYS = LOG_RETENTION_DAYS.maxValue ?? undefined

/**
 * How long the characters' Log keeps its lines
 * (`instance_settings['characterLog']`). Read daily by the cleanup scheduler,
 * which prunes the Log on this alone, whether or not LLM logging is on.
 * 0 (the default) keeps every line.
 */
export function CharacterLogCard() {
  return (
    <BoundedNumberInstanceSetting
      queryKey={queryKeys.settings.characterLog}
      url="/api/v1/settings/character-log"
      field="retentionDays"
      defaultValue={DEFAULT_LOG_RETENTION_DAYS}
      min={MIN_LOG_RETENTION_DAYS}
      max={MAX_LOG_RETENTION_DAYS}
      loadFailureMessage="Failed to load the Log's settings"
      saveFailureMessage="Failed to save the Log's settings"
      successToast="Log retention saved"
      inputId="character-log-retention-days"
      loadingText={<>Consulting the ledger&hellip;</>}
      intro={
        <>
          The Log is the household ledger your characters keep between them &mdash; who owes whom a
          favour, what was settled at the last council, when the clock in the hall was wound. Left
          alone it keeps every line in perpetuity, which is generally what one wants of a ledger.
          Should you prefer the older pages quietly torn out, name the number of days a line may
          stay, and the nightly housekeeping will see to the rest.
        </>
      }
      label={<>Keep Log lines for</>}
      unit="days"
      footnote={
        <>
          Zero keeps every line for good. This dial answers to no one else: the LLM logs keep their
          own hours on the LLM Logging card, and the Log is tended whether or not those are kept at all.
        </>
      }
    />
  )
}
