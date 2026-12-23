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

  // Appearance
  appearance: () => import('./appearance/appearance-card').then((m) => m.AppearanceCard),
  tags: () => import('./tags/tags-card').then((m) => m.TagsCard),

  // Data & Maintenance
  'backup-restore': () => import('../settings-data/backup-restore-card').then((m) => m.BackupRestoreCard),
  'import-export': () => import('../settings-data/import-export-card').then((m) => m.ImportExportCard),
  'tasks-queue': () => import('./cards/tasks-queue-card').then((m) => m.SettingsTasksQueueCard),
};

export const PROVIDERS_CARD_PARTS: ProvidersCardParts = {
  editors: () => import('../settings-providers/providers-card/provider-editors').then((m) => m.ProviderEditorsPart),
  apiKeyCard: () => import('../settings-providers/providers-card/provider-key-card').then((m) => m.ProviderKeyCard),
  addMenu: () => import('../settings-providers/providers-card/provider-add-menu').then((m) => m.ProviderAddMenu),
};
