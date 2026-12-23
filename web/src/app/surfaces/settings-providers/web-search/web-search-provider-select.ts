import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { takenChoice } from '../../../ui/taken-choice';
import { injectWebSearchSettings, type WebSearchProviderOption } from './web-search-settings';

const NO_PROVIDERS: WebSearchProviderOption[] = [];

/**
 * A native select of the installed search providers that can run (an active
 * API key, or none needed), for choosing which one the `search_web` tool uses:
 * the port of `WebSearchProviderSelect`
 * (`components/web-search/WebSearchProviderSelect.tsx`). Used at all three
 * levels (#433): the global setting (Settings, Games & Tools, Web Search
 * Provider), the project page and the chat sidebar.
 *
 * The empty value means "inherit" or "automatic"; the caller names it with
 * `inheritLabel`, which may be a function of the providers' display names (the
 * chat sidebar names the provider Inherit gives). A saved choice that can no
 * longer run is shown as passed over, which is what the server does.
 *
 * The caller supplies the accessible name: `<label [attr.for]="id">` over
 * `selectId`, or `labelledBy`.
 *
 * @example
 * <label for="wire" class="qt-text-label block">Web search provider</label>
 * <qt-web-search-provider-select selectId="wire" [value]="chosen()" inheritLabel="Automatic" (chosen)="save($event)" />
 */
@Component({
  selector: 'qt-web-search-provider-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block', '[attr.title]': 'null' },
  template: `
    <!-- Named by the caller's label over selectId, or by labelledBy. -->
    <select
      #choice
      [attr.id]="selectId() ?? null"
      [attr.aria-labelledby]="labelledBy() ?? null"
      [attr.title]="title() ?? null"
      [class]="selectClass()"
      [disabled]="disabled() || settings.isLoading()"
      (change)="chosen.emit(takenChoice(choice, selected()) || null)"
    >
      <option value="" [selected]="selected() === ''">{{ emptyLabel() }}</option>
      @if (unusable(); as label) {
        <option [value]="selected()" [selected]="true">{{ label }}</option>
      }
      @for (provider of ready(); track provider.providerName) {
        <option [value]="provider.providerName" [selected]="provider.providerName === selected()">{{ provider.displayName }}</option>
      }
    </select>
  `,
})
export class WebSearchProviderSelect {
  readonly selectId = input<string>();
  readonly labelledBy = input<string>();
  readonly value = input<string | null | undefined>();
  /** The empty option's label, or a function of a provider name → its display name. */
  readonly inheritLabel = input.required<string | ((displayNameOf: (providerName: string) => string) => string)>();
  readonly disabled = input(false);
  readonly selectClass = input('qt-select w-full max-w-md');
  readonly title = input<string>();

  /** A provider's name, or null for the empty choice. */
  readonly chosen = output<string | null>();

  protected readonly takenChoice = takenChoice;
  protected readonly settings = injectWebSearchSettings();
  private readonly providers = computed(() => this.settings.data()?.providers ?? NO_PROVIDERS);
  protected readonly ready = computed(() => this.providers().filter((provider) => provider.ready));
  protected readonly selected = computed(() => this.value() ?? '');

  protected readonly unusable = computed(() => {
    const selected = this.selected();
    if (this.settings.isLoading() || selected === '') return null;
    const provider = this.providers().find((one) => one.providerName === selected);
    if (provider?.ready) return null;
    return provider
      ? `${provider.displayName} — no API key, so passed over`
      : `${selected} — no longer installed, so passed over`;
  });

  protected readonly emptyLabel = computed(() => {
    const label = this.inheritLabel();
    if (typeof label !== 'function') return label;
    return label((name) => this.providers().find((provider) => provider.providerName === name)?.displayName ?? name);
  });
}
