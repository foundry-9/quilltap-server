import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  viewChild,
  type Type,
} from '@angular/core';

import type { ApiKeyListRow } from '@/lib/api/contract/responses/api-keys';
import {
  COURIER_PROVIDER_GROUP,
  KIND_PERSONA,
  PROVIDER_PROFILE_KIND_LABELS,
  providerCardDomId,
  type ProviderGroup,
} from '@/lib/settings/provider-groups';

import { Icon } from '../../../ui/icon';
import { ProviderIcon } from '../../../ui/provider-icon';
import { notPortedSentence } from '../../../workspace/doors';
import { PersonaBadge } from '../persona-badge';
import type { AddMenuInputs, ApiKeyCardInputs, ProviderEditors } from './providers-parts';

/** A profile of any kind, as far as a provider's card reads one. */
export interface ProviderProfileRow {
  id: string;
  name: string;
  provider?: string | null;
  apiKeyId?: string | null;
  transport?: string | null;
  modelName?: string | null;
}

export type SettingsProviderGroup = ProviderGroup<ApiKeyListRow, ProviderProfileRow, ProviderProfileRow, ProviderProfileRow>;
export type ProviderProfileEntry = SettingsProviderGroup['profiles'][number];

/**
 * One provider: its keys, and every profile that uses it. The port of
 * `ProviderCard` (`components/settings/cards/providers-by-provider.tsx`).
 *
 * Folded until it is opened or `focused` (an attention chip's target), which
 * also scrolls to it. A key's own card and the Add menu are other lanes'
 * (`providers-parts.ts`).
 */
@Component({
  selector: 'qt-provider-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgComponentOutlet, PersonaBadge, ProviderIcon],
  // A block, not `contents`: its parent spaces its children with margins, which a `contents` box cannot take.
  host: { class: 'block' },
  template: `
    <section
      #section
      class="qt-settings-provider-card"
      [id]="domId()"
      [attr.aria-labelledby]="domId() + '-heading'"
      [attr.data-provider]="group().provider"
    >
      <button
        type="button"
        class="qt-settings-provider-card-header"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="domId() + '-body'"
        (click)="open.set(!open())"
      >
        <span class="qt-settings-provider-card-identity">
          @if (!isCourier()) {
            <qt-provider-icon [provider]="group().provider" [decorative]="true" />
          }
          <span class="min-w-0">
            <span [id]="domId() + '-heading'" class="qt-settings-provider-card-title block">{{ displayName() }}</span>
            <span class="qt-settings-provider-card-summary block">{{ summary() }}</span>
          </span>
        </span>
        <qt-icon
          name="chevron-down"
          class="w-5 h-5 qt-settings-provider-card-chevron"
          [class.qt-settings-provider-card-chevron-open]="open()"
        />
      </button>

      @if (open()) {
        <div class="qt-settings-provider-card-body" [id]="domId() + '-body'">
          @if (addMenu(); as menu) {
            <div class="flex items-center justify-end">
              <ng-container [ngComponentOutlet]="menu" [ngComponentOutletInputs]="addMenuInputs()" />
            </div>
          }

          @if (group().keys.length > 0) {
            <div>
              <h4 class="qt-text-label mb-2">Keys</h4>
              @if (apiKeyCard(); as card) {
                <div class="qt-card-grid-auto">
                  @for (key of group().keys; track key.id) {
                    <ng-container [ngComponentOutlet]="card" [ngComponentOutletInputs]="keyInputs(key)" />
                  }
                </div>
              } @else {
                <p class="qt-text-secondary">{{ keysNotPorted }}</p>
              }
            </div>
          }

          <div>
            <h4 class="qt-text-label mb-2">Profiles</h4>
            @if (group().profiles.length === 0) {
              <p class="qt-text-small qt-text-muted">No profiles use {{ displayName() }} yet.</p>
            } @else {
              <ul class="qt-settings-provider-profile-list">
                @for (entry of group().profiles; track entry.kind + '-' + entry.profile.id) {
                  <li>
                    <button
                      type="button"
                      class="qt-settings-provider-profile-row"
                      [attr.data-kind]="entry.kind"
                      (click)="profileOpened.emit(entry)"
                    >
                      <span class="qt-settings-provider-kind-badge">{{ kindLabels[entry.kind] }}</span>
                      <span class="min-w-0 flex-1">
                        <span class="block truncate">{{ entry.profile.name }}</span>
                        @if (entry.profile.modelName) {
                          <span class="qt-settings-provider-profile-model block">{{ entry.profile.modelName }}</span>
                        }
                      </span>
                      <qt-persona-badge [persona]="kindPersona[entry.kind]" />
                    </button>
                  </li>
                }
              </ul>
            }
          </div>
        </div>
      }
    </section>
  `,
})
export class ProviderCard {
  readonly group = input.required<SettingsProviderGroup>();
  readonly displayName = input.required<string>();
  /** Open and scroll to this card whenever it becomes the target (an attention chip's). */
  readonly focused = input(false);
  readonly editors = input<ProviderEditors | null>(null);
  readonly apiKeyCard = input<Type<unknown> | null>(null);
  readonly addMenu = input<Type<unknown> | null>(null);

  readonly profileOpened = output<ProviderProfileEntry>();

  protected readonly kindLabels = PROVIDER_PROFILE_KIND_LABELS;
  protected readonly kindPersona = KIND_PERSONA;
  protected readonly keysNotPorted = notPortedSentence('The API key card');

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly section = viewChild<ElementRef<HTMLElement>>('section');

  /** Turning `focused` on opens the card, mounted already or not (#287); turning it off leaves it be. */
  protected readonly open = linkedSignal<boolean, boolean>({
    source: this.focused,
    computation: (focused, previous) => focused || (previous?.value ?? false),
  });

  protected readonly domId = computed(() => providerCardDomId(this.group().provider));
  protected readonly isCourier = computed(() => this.group().provider === COURIER_PROVIDER_GROUP);
  protected readonly summary = computed(() => {
    const { keys, profiles } = this.group();
    return [
      // The Courier carries requests by hand; a key count would only mislead.
      this.isCourier() ? 'carried by hand' : keys.length === 1 ? '1 key' : `${keys.length} keys`,
      profiles.length === 1 ? '1 profile' : `${profiles.length} profiles`,
    ].join(' · ');
  });

  protected readonly addMenuInputs = computed<AddMenuInputs & Record<string, unknown>>(() => ({
    provider: this.group().provider,
    displayName: this.displayName(),
    editors: this.editors(),
  }));

  constructor() {
    effect(() => {
      if (!this.focused()) return;
      requestAnimationFrame(() => {
        if (!this.host.nativeElement.isConnected) return;
        this.section()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }

  protected keyInputs(apiKey: ApiKeyListRow): ApiKeyCardInputs & Record<string, unknown> {
    return { apiKey, editors: this.editors() };
  }
}
