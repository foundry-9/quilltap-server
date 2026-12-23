import { InjectionToken, type Type } from '@angular/core';

/**
 * `SETTINGS_CARD_PARTS`: the pieces of this lane's cards that other lanes own
 * (spec 3 §4.4: the slot is here, the component is theirs). **A lane fills one
 * by adding its row**, as `stateEditor`, `enclaveEditor` and
 * `webSearchProviderSelect` have.
 * The component is created with the inputs named here and is listened to for
 * the outputs named here, and no others. Until a row is there, a dialog's
 * button says the piece has not been ported, and a piece drawn in place says
 * so where it would be.
 *
 * | Part | Lane | React | Inputs | Outputs |
 * |---|---|---|---|---|
 * | `stateEditor` | L6 | `StateEditorModal` | `entityType` (`'general'`) | `closed` |
 * | `enclaveEditor` | L2 | `EditEnclaveModal` | `chatId`, `currentTitle` | `closed`, `saved` |
 * | `logViewer` | L7 | `LLMLogViewerModal` | `logs` | `closed` |
 * | `maintenanceDialog` | L7 | `MaintenanceDialog` | none | `closed` |
 * | `webSearchProviderSelect` | L22 | `WebSearchProviderSelect` | `selectId`, `value`, `inheritLabel`, `disabled` | `chosen` (a provider's name, or null) |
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

export type SettingsCardParts = Partial<Record<SettingsCardPart, () => Promise<Type<unknown>>>>;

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
