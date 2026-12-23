import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { queryKeys } from '@/lib/query/keys';

import { fieldId } from '../shared/field-id';
import { injectInstanceSetting } from '../shared/instance-setting';
import { SettingsCardPart } from '../shared/settings-card-part';

/** `GET /api/v1/settings/web-search`, as far as the card reads it. */
interface WebSearchSettings {
  providerName?: string | null;
  providers?: { providerName: string; ready: boolean }[];
}

/**
 * The Web Search Provider card: which service carries the `search_web` tool's
 * queries for the whole instance (#433). The select is lane L22's
 * (`qt-web-search-provider-select`). The port of `WebSearchSettings`.
 */
@Component({
  selector: 'qt-web-search-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SettingsCardPart],
  host: { class: 'block' },
  template: `
    @if (setting.isLoading()) {
      <div class="qt-text-secondary py-2">Consulting the switchboard&hellip;</div>
    } @else if (setting.loadError()) {
      <div class="qt-text-small qt-text-destructive">Failed to load web search settings</div>
    } @else {
      <div class="space-y-3">
        <p class="qt-text-small qt-text-muted">
          When a character reaches for the <code>search_web</code> tool, some wire service must carry the query out into the world. Name the one you favour here. A project may name another for its own chats, and a chat for itself &mdash; the nearer choice wins. Should the chosen service be missing its key or come back empty-handed, Quilltap quietly tries the next in line rather than leave the character in the lurch.
        </p>
        <label class="qt-text-label block" [attr.for]="id">Web search provider</label>
        <qt-settings-card-part
          part="webSearchProviderSelect"
          what="The search provider list"
          [inputs]="select()"
          [outputs]="['chosen']"
          (said)="choose($event.value)"
        />
        @if (providers().length === 0) {
          <p class="qt-text-small">
            No search provider plugin is installed, so there is nothing to choose between.
          </p>
        } @else if (!anyReady()) {
          <p class="qt-text-small">
            None of the installed providers has an API key yet. Add one under API Keys and it will appear here.
          </p>
        }
        <p class="qt-text-small qt-text-muted">
          This governs the <code>search_web</code> tool alone. A connection profile set to use its provider&rsquo;s own native web search goes by that road instead and pays this setting no mind.
        </p>
      </div>
    }
  `,
})
export class WebSearchCard {
  protected readonly id = fieldId();
  protected readonly setting = injectInstanceSetting<WebSearchSettings>({
    queryKey: queryKeys.settings.webSearch,
    url: '/api/v1/settings/web-search',
    saved: 'Web search provider saved',
    failed: (error) => getErrorMessage(error, 'Failed to save web search settings'),
  });
  protected readonly providers = computed(() => this.setting.data()?.providers ?? []);
  protected readonly anyReady = computed(() => this.providers().some((provider) => provider.ready));
  protected readonly select = computed(() => ({
    selectId: this.id,
    value: this.setting.data()?.providerName ?? null,
    inheritLabel: 'Automatic (the first one with a key)',
    disabled: this.setting.saving(),
  }));

  protected choose(providerName: unknown): void {
    void this.setting.save({ providerName: typeof providerName === 'string' ? providerName : null });
  }
}
