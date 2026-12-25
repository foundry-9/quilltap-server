import type { Signal, Type } from '@angular/core';

import type { ProviderProfileKind } from '@/lib/settings/provider-groups';

/**
 * The pieces of the Providers card's *By provider* view that
 * `settings-providers/` owns, each a chunk of its own loaded by its row in
 * `PROVIDERS_CARD_PARTS` (`settings-card-views.ts`).
 *
 * | Part | The old React component |
 * |---|---|
 * | `editors` | `ProfileEditorHost`, `ApiKeyModal`, `useApiKeyActions` |
 * | `apiKeyCard` | `ApiKeyCard` |
 * | `addMenu` | `ItemActionMenu` with `kindsOffered` |
 */
export interface ProvidersCardParts {
  /** The key and profile editors, mounted once under the provider cards and called by them. */
  readonly editors: () => Promise<Type<ProviderEditors>>;
  /** One API key with its Test and Delete. Its inputs are {@link ApiKeyCardInputs}. */
  readonly apiKeyCard: () => Promise<Type<unknown>>;
  /** A provider's "+ Add" menu. Its inputs are {@link AddMenuInputs}. */
  readonly addMenu: () => Promise<Type<unknown>>;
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
