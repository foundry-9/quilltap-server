import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';

import type { ProvidersView } from '@/lib/settings/provider-groups';
import { hostedCardsOf } from '@/lib/settings/registry';

import { CollapsibleCard, CollapsibleCardBadge, CollapsibleCardBody } from '../../../ui/collapsible-card';
import { PersonaBadge } from '../persona-badge';
import { SettingsCardBody } from '../settings-card-body';
import { SettingsCardContext } from '../settings-card-context';
import { ProvidersByProvider } from './providers-by-provider';
import { ProvidersViewChoice } from './providers-view';

/**
 * The Providers card, two views over the same lists: *By provider* (one card
 * per configured provider) and *By kind* (the four kind cards the registry
 * says it hosts). The port of `ProvidersCard`
 * (`components/settings/cards/providers-card.tsx`).
 *
 * A deep link to a hosted card (`?section=image-profiles`) shows *By kind*
 * with that card open; a missing key's chip shows *By provider* with the
 * provider's card open. Otherwise the view is the one this browser last chose.
 */
@Component({
  selector: 'qt-providers-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBadge, CollapsibleCardBody, PersonaBadge, ProvidersByProvider, SettingsCardBody],
  host: { class: 'contents' },
  template: `
    <div class="space-y-4">
      <div class="qt-tab-group inline-flex" role="group" aria-label="Arrange providers">
        <button
          type="button"
          class="qt-tab"
          [class.qt-tab-active]="view() === 'provider'"
          [attr.aria-pressed]="view() === 'provider'"
          (click)="choose('provider')"
        >
          By provider
        </button>
        <button
          type="button"
          class="qt-tab"
          [class.qt-tab-active]="view() === 'kind'"
          [attr.aria-pressed]="view() === 'kind'"
          (click)="choose('kind')"
        >
          By kind
        </button>
      </div>

      @if (view() === 'provider') {
        <qt-providers-by-provider [focusProvider]="context.focusProvider()" />
      } @else {
        <div class="space-y-4">
          @for (card of hosted; track card.id) {
            <!-- The card has no box of its own to take a margin; this div takes the spacing of the list. -->
            <div>
              <qt-collapsible-card
                [title]="card.title"
                [description]="card.description"
                [sectionId]="card.id"
                [highlight]="context.highlight()"
                [forceOpen]="context.focusCard() === card.id"
              >
                <qt-persona-badge qtCollapsibleCardBadge [persona]="card.persona" />
                <ng-template qtCollapsibleCardBody><qt-settings-card-body [card]="card" /></ng-template>
              </qt-collapsible-card>
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class ProvidersCard {
  protected readonly context = inject(SettingsCardContext);
  private readonly stored = inject(ProvidersViewChoice);
  protected readonly hosted = hostedCardsOf('providers');

  /**
   * A deep link to a kind card wins until the person picks a view themselves,
   * and a new target (another chip or link arriving while the card is open)
   * wins again (#287).
   */
  private readonly overridden = linkedSignal<string, boolean>({
    source: () => `${this.context.focusCard() ?? ''}|${this.context.focusProvider() ?? ''}`,
    computation: () => false,
  });
  private readonly forced = computed<ProvidersView | null>(() => {
    const focus = this.context.focusCard();
    if (focus && this.hosted.some((card) => card.id === focus)) return 'kind';
    return this.context.focusProvider() ? 'provider' : null;
  });
  protected readonly view = computed<ProvidersView>(() => {
    const forced = this.forced();
    return forced && !this.overridden() ? forced : this.stored.view();
  });

  protected choose(view: ProvidersView): void {
    this.overridden.set(true);
    this.stored.view.set(view);
  }
}
