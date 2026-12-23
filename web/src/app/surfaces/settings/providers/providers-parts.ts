import type { Signal, Type } from '@angular/core';

import type { ProviderProfileKind } from '@/lib/settings/provider-groups';

/**
 * The pieces of the Providers card's *By provider* view that other lanes own
 * (spec 3 §4.4: this lane has the slots, they have the components). Each is
 * filled by a loader in `PROVIDERS_CARD_PARTS` (`settings-card-views.ts`);
 * until then the view says the piece has not been ported where a person would
 * meet it.
 *
 * | Part | Lane | React |
 * |---|---|---|
 * | `editors` | L22 | `ProfileEditorHost`, `ApiKeyModal`, `useApiKeyActions` |
 * | `apiKeyCard` | L22 | `ApiKeyCard` |
 * | `addMenu` | L22, over L14's item menu | `ItemActionMenu` with `kindsOffered` |
 */
export interface ProvidersCardParts {
  /** The key and profile editors, mounted once under the provider cards and called by them. */
  editors?: () => Promise<Type<ProviderEditors>>;
  /** One API key with its Test and Delete. Its inputs are {@link ApiKeyCardInputs}. */
  apiKeyCard?: () => Promise<Type<unknown>>;
  /** A provider's "+ Add" menu. Its inputs are {@link AddMenuInputs}. */
  addMenu?: () => Promise<Type<unknown>>;
}

/**
 * What the provider cards ask of the editors: a component with no inputs that
 * draws the dialogs it opens. It refreshes the lists it changes itself
 * (`injectInvalidateProfileLists`).
 */
export abstract class ProviderEditors {
  /** Open the key dialog, on `provider` when one is given. */
  abstract addKey(provider?: string): void;
  /** Open the profile editor on a new profile of `kind` for `provider`. */
  abstract addProfile(kind: ProviderProfileKind, provider: string): void;
  /** Open the profile editor on `profile`, a row of the kind's list. */
  abstract editProfile(kind: ProviderProfileKind, profile: { id: string }): void;
  /** Why the last key could not be deleted; the view shows it above the cards. */
  abstract readonly keyDeleteError: Signal<string | null>;
}

/** What `apiKeyCard` is given. It wears Saquel's persona badge (`qt-persona-badge`) in its header. */
export interface ApiKeyCardInputs {
  /** The row of the key list (`ApiKeyListRow`). */
  apiKey: unknown;
  editors: ProviderEditors | null;
}

/** What `addMenu` is given. */
export interface AddMenuInputs {
  provider: string;
  /** What the provider is called: the menu is "Add to <displayName>". */
  displayName: string;
  editors: ProviderEditors | null;
}
