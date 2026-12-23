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
  'api-keys': () => import('../settings-providers/api-keys/api-keys-card').then((m) => m.ApiKeysCard),
  'connection-profiles': () =>
    import('../settings-providers/cards/connection-profiles-card').then((m) => m.ConnectionProfilesCard),
  'image-profiles': () => import('../settings-providers/cards/image-profiles-card').then((m) => m.ImageProfilesCard),
  'embedding-profiles': () =>
    import('../settings-providers/cards/embedding-profiles-card').then((m) => m.EmbeddingProfilesCard),
  plugins: () => import('../settings-providers/plugins/plugins-card').then((m) => m.PluginsCard),
  'cheap-llm': () => import('../settings-cards/chat/cheap-llm-card').then((m) => m.CheapLlmCard),
  'chat-parallel-calls': () => import('../settings-cards/system/chat-parallel-calls-card').then((m) => m.ChatParallelCallsCard),

  // Composer & Display
  'composition-mode': () => import('../settings-cards/chat/composition-mode-card').then((m) => m.CompositionModeCard),
  'composer-spellcheck': () => import('../settings-cards/chat/composer-card').then((m) => m.ComposerCard),
  'composer-slash-commands': () => import('../settings-cards/chat/slash-commands-card').then((m) => m.SlashCommandsCard),
  'composer-doc-references': () => import('../settings-cards/chat/doc-references-card').then((m) => m.DocReferencesCard),
  'text-replacements': () => import('../settings-cards/chat/text-replacement-card').then((m) => m.TextReplacementCard),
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
  'memory-extraction-grain': () => import('../settings-cards/memory/memory-extraction-grain-card').then((m) => m.MemoryExtractionGrainCard),
  'memory-recall': () => import('../settings-cards/memory/memory-recall-card').then((m) => m.MemoryRecallCard),
  'memory-maintenance': () => import('../settings-cards/memory/memory-maintenance-card').then((m) => m.MemoryMaintenanceCard),
  'memory-backfill': () => import('../settings-cards/memory/memory-backfill-card').then((m) => m.MemoryBackfillCard),
  'memory-regenerate': () => import('../settings-cards/memory/memory-regenerate-card').then((m) => m.MemoryRegenerateCard),
  'conversation-summaries-regenerate': () => import('../settings-cards/memory/conversation-summary-regenerate-card').then((m) => m.ConversationSummaryRegenerateCard),

  // Characters & Prompts
  'roleplay-templates': () => import('../settings-cards/templates/roleplay-templates-card').then((m) => m.RoleplayTemplatesCard),
  prompts: () => import('../settings-cards/prompts/prompts-card').then((m) => m.PromptsCard),
  'core-whisper': () => import('../settings-cards/chat/core-whisper-card').then((m) => m.CoreWhisperCard),
  taboo: () => import('../settings-cards/system/taboo-card').then((m) => m.TabooCard),
  'character-generation': () => import('../settings-cards/system/character-generation-card').then((m) => m.CharacterGenerationCard),

  // Images
  'story-backgrounds': () => import('../settings-cards/chat/story-backgrounds-card').then((m) => m.StoryBackgroundsCard),
  'wardrobe-images': () => import('../settings-cards/chat/wardrobe-images-card').then((m) => m.WardrobeImagesCard),
  'default-aesthetics': () => import('../settings-cards/system/default-aesthetics-card').then((m) => m.DefaultAestheticsCard),
  'image-description': () => import('../settings-cards/chat/image-description-card').then((m) => m.ImageDescriptionCard),

  // Games & Tools
  automation: () => import('../settings-cards/chat/automation-card').then((m) => m.AutomationCard),
  'custom-tools': () => import('../settings-cards/chat/custom-tools-card').then((m) => m.CustomToolsCard),
  'general-state': () => import('../settings-cards/system/general-state-card').then((m) => m.GeneralStateCard),
  'agent-mode': () => import('../settings-cards/chat/agent-mode-card').then((m) => m.AgentModeCard),
  'answer-confirmation': () => import('../settings-cards/chat/answer-confirmation-card').then((m) => m.AnswerConfirmationCard),
  'brahma-console': () => import('../settings-cards/system/brahma-console-card').then((m) => m.BrahmaConsoleCard),
  'web-search': () => import('../settings-cards/system/web-search-card').then((m) => m.WebSearchCard),
  'autonomous-rooms': () => import('../settings-cards/chat/autonomous-rooms-card').then((m) => m.AutonomousRoomsCard),
  'autonomous-room-schedules': () => import('../settings-cards/system/autonomous-room-schedules-card').then((m) => m.AutonomousRoomSchedulesCard),

  // Moderation
  'on-duty': () => import('../settings-cards/concierge/on-duty-card').then((m) => m.OnDutyCard),
  'uncensored-desk': () => import('../settings-cards/concierge/uncensored-desk-card').then((m) => m.UncensoredDeskCard),
  refusals: () => import('../settings-cards/concierge/refusals-card').then((m) => m.RefusalsCard),
  display: () => import('../settings-cards/concierge/display-card').then((m) => m.DisplayCard),
  'pre-screening': () => import('../settings-cards/concierge/pre-screening-card').then((m) => m.PreScreeningCard),

  // Appearance
  appearance: () => import('./appearance/appearance-card').then((m) => m.AppearanceCard),
  'dynamic-backgrounds': () => import('../settings-cards/chat/dynamic-backgrounds-card').then((m) => m.DynamicBackgroundsCard),
  'avatar-settings': () => import('../settings-cards/chat/avatar-settings-card').then((m) => m.AvatarSettingsCard),
  calliope: () => import('../settings-cards/system/calliope-card').then((m) => m.CalliopeCard),
  tags: () => import('./tags/tags-card').then((m) => m.TagsCard),

  // Security
  'encryption-passphrase': () => import('../settings-cards/system/encryption-passphrase-card').then((m) => m.EncryptionPassphraseCard),
  'auto-lock': () => import('../settings-cards/system/auto-lock-card').then((m) => m.AutoLockCard),
  'delete-all-data': () => import('../settings-cards/system/delete-all-data-card').then((m) => m.DeleteAllDataCard),

  // Data & Maintenance
  'backup-restore': () => import('../settings-data/backup-restore-card').then((m) => m.BackupRestoreCard),
  'import-export': () => import('../settings-data/import-export-card').then((m) => m.ImportExportCard),
  'llm-logging': () => import('../settings-cards/chat/llm-logging-card').then((m) => m.LlmLoggingCard),
  'llm-logs': () => import('../settings-cards/system/llm-logs-card').then((m) => m.LlmLogsCard),
  'capabilities-report': () => import('../settings-cards/system/capabilities-report-card').then((m) => m.CapabilitiesReportCard),
  'tasks-queue': () => import('./cards/tasks-queue-card').then((m) => m.SettingsTasksQueueCard),
};

export const PROVIDERS_CARD_PARTS: ProvidersCardParts = {
  editors: () => import('../settings-providers/providers-card/provider-editors').then((m) => m.ProviderEditorsPart),
  apiKeyCard: () => import('../settings-providers/providers-card/provider-key-card').then((m) => m.ProviderKeyCard),
  addMenu: () => import('../settings-providers/providers-card/provider-add-menu').then((m) => m.ProviderAddMenu),
};
