import { ChangeDetectionStrategy, Component, computed, input, model, output } from '@angular/core';

import type { NpmPlugin } from '@/lib/ui/plugins';

import { BrandName } from '../../../ui/brand-name';
import { Icon } from '../../../ui/icon';
import { SettingsCard, SettingsCardHeaderExtra, type SettingsCardBadge } from '../../../ui/settings-card';

/**
 * The Plugins card's Browse npm view: a search of the registry, and Install.
 * From `PluginsTab` (`components/settings/plugins-tab.tsx`). The words typed
 * and what they found are the card's, so they outlast a visit to another view.
 */
@Component({
  selector: 'qt-browse-plugins',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BrandName, Icon, SettingsCard, SettingsCardHeaderExtra],
  host: { class: 'block space-y-4' },
  template: `
    <div>
      <h2 class="qt-heading-4 mb-2">Browse npm Plugins</h2>
      <p class="qt-text-small">
        Search and install plugins from the npm registry. All <qt-brand-name /> plugins start with "qtap-plugin-".
      </p>
    </div>

    <div class="flex gap-2">
      <div class="flex-1 relative">
        <input
          #box
          type="text"
          class="qt-input"
          placeholder="Search plugins (e.g., 'llm', 'theme', 'openai')..."
          aria-label="Search npm plugins"
          [value]="query()"
          (input)="query.set(box.value)"
          (keydown.enter)="searchAsked.emit()"
        />
      </div>
      <button
        type="button"
        class="qt-button-primary flex items-center gap-2"
        [disabled]="searching()"
        (click)="searchAsked.emit()"
      >
        @if (searching()) {
          <div class="qt-spinner-sm"></div>
          <ng-container>Searching...</ng-container>
        } @else {
          <ng-container>Search</ng-container>
        }
      </button>
    </div>

    <p class="qt-text-small qt-text-secondary">Leave empty and click Search to see all available plugins.</p>

    <div class="qt-card-grid-auto">
      @if (results().length === 0 && !searching()) {
        <div class="qt-card p-8 text-center">
          <qt-icon name="search" class="mx-auto h-12 w-12 qt-text-secondary/50" />
          <h3 class="mt-4 text-lg qt-text-brand">Search for Plugins</h3>
          <p class="mt-2 qt-text-small">Enter a search term or click Search to browse available plugins.</p>
        </div>
      }

      @for (row of rows(); track row.plugin.name) {
        @let plugin = row.plugin;
        <qt-settings-card
          [title]="plugin.name"
          [subtitle]="plugin.description || 'No description available'"
          [badges]="row.badges"
        >
          @if (row.installed) {
            <span qtSettingsCardHeaderExtra class="qt-badge-secondary">Installed</span>
          } @else {
            <button
              qtSettingsCardHeaderExtra
              type="button"
              class="qt-button-primary qt-button-sm"
              [disabled]="busyPackage() === plugin.name"
              (click)="installAsked.emit(plugin.name)"
            >
              {{ busyPackage() === plugin.name ? 'Installing...' : 'Install' }}
            </button>
          }

          <div class="flex items-center gap-4 qt-text-small qt-text-secondary mt-1">
            @if (plugin.author) {
              <span>by {{ plugin.author }}</span>
            }
            @if (row.updated) {
              <span>Updated {{ row.updated }}</span>
            }
          </div>

          @if (row.keywords.length > 0) {
            <div class="flex flex-wrap gap-1.5 mt-2">
              @for (keyword of row.keywords; track $index) {
                <span class="qt-badge-secondary">{{ keyword }}</span>
              }
            </div>
          }
        </qt-settings-card>
      }
    </div>
  `,
})
export class BrowsePlugins {
  /** The words in the search box. */
  readonly query = model.required<string>();
  readonly results = input.required<readonly NpmPlugin[]>();
  readonly searching = input.required<boolean>();
  /** The names of the installed plugins. */
  readonly installed = input.required<ReadonlySet<string>>();
  /** The package being installed or taken away. */
  readonly busyPackage = input.required<string | null>();

  readonly searchAsked = output<void>();
  readonly installAsked = output<string>();

  protected readonly rows = computed(() =>
    this.results().map((plugin) => {
      const installed = this.installed().has(plugin.name);
      const badges: SettingsCardBadge[] = [{ text: `v${plugin.version}`, variant: 'muted' }];
      if (installed) badges.push({ text: 'Installed', variant: 'success' });
      return {
        plugin,
        installed,
        badges,
        updated: plugin.updated ? new Date(plugin.updated).toLocaleDateString() : null,
        keywords: (plugin.keywords ?? []).slice(0, 5),
      };
    }),
  );
}
