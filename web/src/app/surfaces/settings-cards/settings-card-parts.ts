import { InjectionToken, type Type } from '@angular/core';

/**
 * `SETTINGS_CARD_PARTS`: the pieces of these cards that other folders own,
 * each a chunk of its own. The component is created with the inputs named here
 * and is listened to for the outputs named here, and no others.
 *
 * | Part | The old React component | Inputs | Outputs |
 * |---|---|---|---|
 * | `stateEditor` | `StateEditorModal` | `entityType` (`'general'`) | `closed` |
 * | `enclaveEditor` | `EditEnclaveModal` | `chatId`, `currentTitle` | `closed`, `saved` |
 * | `logViewer` | `LLMLogViewerModal` | `logs` | `closed` |
 * | `maintenanceDialog` | `MaintenanceDialog` | none | `closed` |
 * | `webSearchProviderSelect` | `WebSearchProviderSelect` | `selectId`, `value`, `inheritLabel`, `disabled` | `chosen` (a provider's name, or null) |
 *
 * Each dialog part is mounted when it is asked for and taken away when it
 * says `closed`, so it opens as soon as it exists.
 */
export type SettingsCardPart =
  | 'stateEditor'
  | 'enclaveEditor'
  | 'logViewer'
  | 'maintenanceDialog'
  | 'webSearchProviderSelect';

export type SettingsCardParts = Readonly<Record<SettingsCardPart, () => Promise<Type<unknown>>>>;

export const SETTINGS_CARD_PARTS: SettingsCardParts = {
  stateEditor: () => import('../salon-tools/state-editor').then((m) => m.StateEditor),
  enclaveEditor: () => import('../new-chat/edit-enclave-modal').then((m) => m.EditEnclaveModal),
  logViewer: () => import('../salon-keeping/log-viewer-modal').then((m) => m.LlmLogViewerModal),
  maintenanceDialog: () => import('../salon-keeping/maintenance-dialog').then((m) => m.MaintenanceDialog),
  webSearchProviderSelect: () =>
    import('../settings-providers/web-search/web-search-provider-select').then((m) => m.WebSearchProviderSelect),
};

/** The parts as the cards read them; a spec provides its own. */
export const SETTINGS_CARD_PARTS_MAP = new InjectionToken<SettingsCardParts>('qt settings card parts', {
  providedIn: 'root',
  factory: () => SETTINGS_CARD_PARTS,
});
