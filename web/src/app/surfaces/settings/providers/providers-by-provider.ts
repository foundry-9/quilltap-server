import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ViewContainerRef,
  computed,
  inject,
  input,
  signal,
  viewChild,
  type Type,
} from '@angular/core';

import type { ApiKeyListRow } from '@/lib/api/contract/responses/api-keys';
import { getErrorMessage } from '@/lib/error-utils';
import { COURIER_DISPLAY_NAME, COURIER_PROVIDER_GROUP, groupByProvider } from '@/lib/settings/provider-groups';

import {
  injectApiKeys,
  injectConnectionProfiles,
  injectEmbeddingProfiles,
  injectImageProfiles,
  injectProviders,
} from '../../../data/profiles';
import { ErrorAlert } from '../../../ui/error-alert';
import { LoadingState } from '../../../ui/loading-state';
import { ToastService } from '../../../ui/toast.service';
import { PROVIDERS_CARD_PARTS_MAP } from '../settings-card-map';
import { ProviderCard, type ProviderProfileEntry, type ProviderProfileRow } from './provider-card';
import type { ProviderEditors } from './providers-parts';

/** A provider as `GET /api/v1/providers` lists it, as far as this view reads one. */
interface ProviderListing {
  name: string;
  displayName?: string;
}

const EMPTY: never[] = [];

function partFailed(part: string, error: unknown): void {
  console.error('[Settings] A part of the Providers card failed to load', { part, error });
}

/** The component of a part, or null until it has loaded. */
function part(name: string, load: () => Promise<Type<unknown>>) {
  const component = signal<Type<unknown> | null>(null);
  load().then(component.set, (error: unknown) => partFailed(name, error));
  return component.asReadonly();
}

/**
 * The Providers card's *By provider* view: a card per configured provider (one
 * with a key, or one any profile names), then *Add a provider*. The port of
 * `ProvidersByProvider`
 * (`components/settings/cards/providers-by-provider.tsx`).
 *
 * Every list is read once, here, through the shared read functions; the
 * provider cards are views over that one read. Coming back to the view reads
 * them again, as a belt to the writers' invalidation.
 */
@Component({
  selector: 'qt-providers-by-provider',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, LoadingState, ProviderCard],
  host: { class: 'contents' },
  template: `
    @if (loading() && !loadError()) {
      <qt-loading-state message="Loading providers..." />
    } @else {
      <div class="space-y-4">
        @if (loadError(); as error) {
          <div><qt-error-alert [message]="errorText(error)" retryable (retried)="reload()" /></div>
        }
        @if (editors()?.keyDeleteError(); as message) {
          <div><qt-error-alert [message]="message" /></div>
        }

        @for (group of groups(); track group.provider) {
          <qt-provider-card
            [group]="group"
            [displayName]="displayName(group.provider)"
            [focused]="focusProvider() === group.provider"
            [editors]="editors()"
            [apiKeyCard]="apiKeyCard()"
            [addMenu]="addMenu()"
            (profileOpened)="openProfile($event)"
          />
        }

        <section class="qt-settings-provider-card qt-settings-provider-card-add p-4" aria-labelledby="provider-add-heading">
          <h4 id="provider-add-heading" class="qt-settings-provider-card-title">Add a provider</h4>
          <p class="qt-text-small qt-text-muted mt-1 mb-3">
            {{
              groups().length > 0
                ? 'Bring another provider aboard with its key, or let the Setup Wizard walk you through it.'
                : 'No providers yet. Add a key, or let the Setup Wizard walk you through it.'
            }}
          </p>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="qt-button-primary qt-button-sm" (click)="addKey()">Add an API key</button>
            <a href="/settings/wizard" class="qt-button-secondary qt-button-sm">Open the Setup Wizard</a>
          </div>
        </section>
      </div>
    }
    <ng-container #editorsSlot />
  `,
})
export class ProvidersByProvider {
  /** A provider whose card to open (an attention chip's, or a link's). */
  readonly focusProvider = input<string | null>(null);

  private readonly toasts = inject(ToastService);
  private readonly parts = inject(PROVIDERS_CARD_PARTS_MAP);
  private readonly editorsSlot = viewChild.required('editorsSlot', { read: ViewContainerRef });

  protected readonly editors = signal<ProviderEditors | null>(null);
  /** The editors once they are in the page, or null when they cannot be had: a press before then waits for them. */
  private readonly editorsReady: Promise<ProviderEditors | null>;
  protected readonly apiKeyCard = part('apiKeyCard', this.parts.apiKeyCard);
  protected readonly addMenu = part('addMenu', this.parts.addMenu);

  private readonly keys = injectApiKeys<ApiKeyListRow>({ refetchOnMount: 'always' });
  private readonly connection = injectConnectionProfiles<ProviderProfileRow>({ refetchOnMount: 'always' });
  private readonly image = injectImageProfiles<ProviderProfileRow>({ refetchOnMount: 'always' });
  private readonly embedding = injectEmbeddingProfiles<ProviderProfileRow>({ refetchOnMount: 'always' });
  private readonly providers = injectProviders<ProviderListing>();

  protected readonly loading = computed(
    () => this.keys.isPending() || this.connection.isPending() || this.image.isPending() || this.embedding.isPending(),
  );
  protected readonly loadError = computed(
    () => this.keys.error() || this.connection.error() || this.image.error() || this.embedding.error(),
  );

  protected readonly groups = computed(() => {
    const grouped = groupByProvider({
      keys: this.keys.data() ?? EMPTY,
      connection: this.connection.data() ?? EMPTY,
      image: this.image.data() ?? EMPTY,
      embedding: this.embedding.data() ?? EMPTY,
    });
    // The Courier calls no provider, so it stands apart: after every API provider.
    const isCourier = (name: string) => (name === COURIER_PROVIDER_GROUP ? 1 : 0);
    return grouped.sort(
      (a, b) =>
        isCourier(a.provider) - isCourier(b.provider) || this.listedName(a.provider).localeCompare(this.listedName(b.provider)),
    );
  });

  constructor() {
    let destroyed = false;
    const slot = this.editorsSlot;
    this.editorsReady = this.parts.editors().then(
      (component) => {
        if (destroyed) return null;
        const editors = slot().createComponent(component).instance;
        this.editors.set(editors);
        return editors;
      },
      (error: unknown) => {
        partFailed('editors', error);
        if (!destroyed) this.toasts.error('The profile and key editors could not be fetched from the server.');
        return null;
      },
    );
    inject(DestroyRef).onDestroy(() => (destroyed = true));
  }

  protected displayName(provider: string): string {
    return provider === COURIER_PROVIDER_GROUP ? COURIER_DISPLAY_NAME : this.listedName(provider);
  }

  protected errorText(error: unknown): string {
    return getErrorMessage(error, 'Failed to load providers');
  }

  protected reload(): void {
    for (const list of [this.keys, this.connection, this.image, this.embedding]) void list.refetch();
  }

  protected openProfile(entry: ProviderProfileEntry): void {
    void this.editorsReady.then((editors) => editors?.editProfile(entry.kind, entry.profile));
  }

  protected addKey(): void {
    void this.editorsReady.then((editors) => editors?.addKey());
  }

  private listedName(provider: string): string {
    return this.providers.data()?.find((listing) => listing.name === provider)?.displayName || provider;
  }
}
