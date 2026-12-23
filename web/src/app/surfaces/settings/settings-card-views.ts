/**
 * `SETTINGS_CARD_VIEWS`: what each settings card draws inside it, by its id in
 * the settings registry (`lib/settings/registry.ts`). The counterpart of
 * React's `SETTINGS_CARD_COMPONENTS` (`components/settings/cards.tsx`).
 *
 * The registry says what a card is called, where it lives and whom it belongs
 * to; this map says what renders in it. **A lane fills a card by adding its
 * row here**: `'card-id': () => import('…').then((m) => m.TheCard)`. The body
 * is a standalone component with no inputs: what the page tells it (the
 * address's focus, the search terms) it takes from `SettingsCardContext`
 * (`settings-card-context.ts`), and the chat-settings row and the profile
 * lists from `ChatSettingsState` (`chat-settings-state.ts`) or, with their
 * loading and failed branches drawn, `qt-with-chat-settings`. A body loads the
 * first time its card opens and exists only while the card is open.
 *
 * A card with no row says it has not been ported. The hosted cards
 * (`hostedBy: 'providers'`) have rows of their own: a search result draws one
 * alone, and the Providers card's *By kind* view draws all four.
 *
 * `PROVIDERS_CARD_PARTS` below is the same thing for the pieces of the
 * Providers card's *By provider* view that lanes L14 and L22 own.
 */

import type { ProvidersCardParts } from './providers/providers-parts';
import type { SettingsCardViewMap } from './settings-card-map';

export const SETTINGS_CARD_VIEWS: SettingsCardViewMap = {
  // Connections
  'setup-wizard': () => import('./cards/setup-wizard-card').then((m) => m.SetupWizardCard),
  providers: () => import('./providers/providers-card').then((m) => m.ProvidersCard),
  'cheap-llm': () => import('../settings-cards/chat/cheap-llm-card').then((m) => m.CheapLlmCard),
  'chat-parallel-calls': () => import('../settings-cards/system/chat-parallel-calls-card').then((m) => m.ChatParallelCallsCard),

  // Composer & Display
  'composition-mode': () => import('../settings-cards/chat/composition-mode-card').then((m) => m.CompositionModeCard),
  'composer-spellcheck': () => import('../settings-cards/chat/composer-card').then((m) => m.ComposerCard),
  'composer-slash-commands': () => import('../settings-cards/chat/slash-commands-card').then((m) => m.SlashCommandsCard),
  'composer-doc-references': () => import('../settings-cards/chat/doc-references-card').then((m) => m.DocReferencesCard),
  'smart-typography': () => import('../settings-cards/chat/smart-typography-card').then((m) => m.SmartTypographyCard),
  'auto-scroll': () => import('../settings-cards/chat/auto-scroll-card').then((m) => m.AutoScrollCard),
  'token-display': () => import('../settings-cards/chat/token-display-card').then((m) => m.TokenDisplayCard),
  'time-zone': () => import('../settings-cards/chat/time-zone-card').then((m) => m.TimeZoneCard),
  'thinking-display': () => import('../settings-cards/chat/thinking-display-card').then((m) => m.ThinkingDisplayCard),

  // Context & Memory
  'context-compression': () => import('../settings-cards/chat/context-compression-card').then((m) => m.ContextCompressionCard),
  'memory-cascade': () => import('../settings-cards/chat/memory-cascade-card').then((m) => m.MemoryCascadeCard),
  'data-retention': () => import('../settings-cards/system/data-retention-card').then((m) => m.DataRetentionCard),
  'running-history': () => import('../settings-cards/system/running-history-card').then((m) => m.RunningHistoryCard),
  'character-log': () => import('../settings-cards/system/character-log-card').then((m) => m.CharacterLogCard),

  // Characters & Prompts
  'character-generation': () => import('../settings-cards/system/character-generation-card').then((m) => m.CharacterGenerationCard),

  // Images
  'story-backgrounds': () => import('../settings-cards/chat/story-backgrounds-card').then((m) => m.StoryBackgroundsCard),
  'wardrobe-images': () => import('../settings-cards/chat/wardrobe-images-card').then((m) => m.WardrobeImagesCard),
  'image-description': () => import('../settings-cards/chat/image-description-card').then((m) => m.ImageDescriptionCard),

  // Games & Tools
  automation: () => import('../settings-cards/chat/automation-card').then((m) => m.AutomationCard),
  'custom-tools': () => import('../settings-cards/chat/custom-tools-card').then((m) => m.CustomToolsCard),
  'agent-mode': () => import('../settings-cards/chat/agent-mode-card').then((m) => m.AgentModeCard),
  'answer-confirmation': () => import('../settings-cards/chat/answer-confirmation-card').then((m) => m.AnswerConfirmationCard),
  'brahma-console': () => import('../settings-cards/system/brahma-console-card').then((m) => m.BrahmaConsoleCard),

  // Moderation

  // Appearance
  appearance: () => import('./appearance/appearance-card').then((m) => m.AppearanceCard),
  'dynamic-backgrounds': () => import('../settings-cards/chat/dynamic-backgrounds-card').then((m) => m.DynamicBackgroundsCard),
  'avatar-settings': () => import('../settings-cards/chat/avatar-settings-card').then((m) => m.AvatarSettingsCard),
  calliope: () => import('../settings-cards/system/calliope-card').then((m) => m.CalliopeCard),
  tags: () => import('./tags/tags-card').then((m) => m.TagsCard),

  // Security

  // Data & Maintenance
  'llm-logging': () => import('../settings-cards/chat/llm-logging-card').then((m) => m.LlmLoggingCard),
  'tasks-queue': () => import('./cards/tasks-queue-card').then((m) => m.SettingsTasksQueueCard),
};

export const PROVIDERS_CARD_PARTS: ProvidersCardParts = {};
