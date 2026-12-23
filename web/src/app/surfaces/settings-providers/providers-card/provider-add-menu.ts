import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { providerAcceptsApiKey } from '@/lib/llm/api-key-support';
import { COURIER_PROVIDER_GROUP, type ProviderProfileKind } from '@/lib/settings/provider-groups';
import { kindsOffered, providerRow, type ProfileProviderRow } from '@/lib/ui/profiles/provider-facts';

import { injectProviders } from '../../../data/profiles';
import { ItemActionMenu, type MenuEntryLike, type MenuTrigger } from '../../item-browser/item-action-menu';
import type { ProviderEditors } from '../../settings/providers/providers-parts';

type Offers = Record<'key' | ProviderProfileKind, boolean>;

/** The Courier's card offers a Courier connection profile and nothing else. */
const COURIER_OFFERS: Offers = { key: false, connection: true, image: false, embedding: false };
const NO_PROVIDERS: ProfileProviderRow[] = [];

/**
 * A provider's "+ Add" menu: a key, or a profile of any kind its catalogue row
 * serves, with the provider already chosen. The Providers card's `addMenu`
 * part; the menu of `ProviderCard`
 * (`components/settings/cards/providers-by-provider.tsx`).
 */
@Component({
  selector: 'qt-provider-add-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemActionMenu],
  host: { class: 'contents' },
  template: `<qt-item-action-menu [entries]="entries()" [label]="label()" [trigger]="trigger()" />`,
})
export class ProviderAddMenu {
  readonly provider = input.required<string>();
  /** What the provider is called: the menu is "Add to <displayName>". */
  readonly displayName = input.required<string>();
  readonly editors = input<ProviderEditors | null>(null);

  private readonly providers = injectProviders<ProfileProviderRow>();

  private readonly offers = computed<Offers>(() => {
    if (this.provider() === COURIER_PROVIDER_GROUP) return COURIER_OFFERS;
    const listing = providerRow(this.providers.data() ?? NO_PROVIDERS, this.provider());
    return {
      // A provider the list does not know (not loaded, or a plugin gone) may still hold a key.
      key: listing ? providerAcceptsApiKey(listing.configRequirements) : true,
      ...kindsOffered(listing, !!this.providers.data()),
    };
  });

  protected readonly label = computed(() => `Add to ${this.displayName()}`);
  protected readonly trigger = computed<MenuTrigger>(() => ({
    content: '+ Add',
    ariaLabel: this.label(),
    className: 'qt-button-secondary qt-button-sm',
  }));
  protected readonly entries = computed<MenuEntryLike[]>(() => {
    const offers = this.offers();
    const add = (kind: ProviderProfileKind) => () => this.editors()?.addProfile(kind, this.provider());
    return [
      { key: 'key', label: 'API key', onSelect: () => this.editors()?.addKey(this.provider()), disabled: !offers.key },
      { key: 'connection', label: 'Connection profile', onSelect: add('connection'), disabled: !offers.connection },
      { key: 'image', label: 'Image profile', onSelect: add('image'), disabled: !offers.image },
      { key: 'embedding', label: 'Embedding profile', onSelect: add('embedding'), disabled: !offers.embedding },
    ];
  });
}
