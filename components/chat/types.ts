// The shapes moved to `lib/ui/salon/types.ts`, which the Angular Salon shares (5.0 port).
export * from '@/lib/ui/salon/types'

/**
 * Chat-settings shapes the Salon renders with, re-exported from the settings
 * module rather than re-declared here. See the note on `ChatSettings` below.
 */
export type {
  MemoryCascadeAction,
  MemoryCascadePreferences,
  TokenDisplaySettings,
  StoryBackgroundsSettings,
  ConciergeSettings,
} from '@/components/settings/chat-settings/types'

/**
 * The instance's chat-settings row, as the Salon reads it.
 *
 * A re-export, not a copy. This file used to carry its own leaner declaration,
 * and a second declaration is how two readers of the same endpoint come to
 * disagree: the Salon's snapshot and the composer's live query described the
 * same row in different words, so nothing flagged that one of them had gone
 * stale (bug 134). There is one shape, and it is the settings module's.
 */
export type { ChatSettings } from '@/components/settings/chat-settings/types'
