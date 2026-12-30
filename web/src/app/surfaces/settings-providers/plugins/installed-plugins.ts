import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { pluginLoadErrors } from '@/lib/query/entity-lists';
import {
  partitionPluginLoadFailures,
  type Plugin,
  type PluginLoadFailure,
  type PluginSource,
} from '@/lib/ui/plugins';
import { compareTitles } from '@/lib/utils/title-sort';

import { BrandName } from '../../../ui/brand-name';
import { Icon } from '../../../ui/icon';
import { SettingsCard, SettingsCardHeaderExtra, type SettingsCardBadge } from '../../../ui/settings-card';
import { sourceBadge } from './plugin-badges';

/** A plugin to take away: the package npm knows, and what to call it. */
export interface PluginToUninstall {
  packageName: string;
  source: PluginSource;
  title: string;
}

const canUninstall = (source: PluginSource | undefined) => source === 'site' || source === 'npm';

/**
 * The Plugins card's Installed view: every plugin with its switch, and each one
 * that was found but refused at load, with its reason.
 */
@Component({
  selector: 'qt-installed-plugins',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BrandName, Icon, SettingsCard, SettingsCardHeaderExtra],
  host: { class: 'block space-y-4' },
  template: `
    <div>
      <h2 class="qt-heading-4 mb-2">Plugin Management</h2>
      <p class="qt-text-small">
        Manage installed plugins and their status. Enable or disable plugins to control which features are available in <qt-brand-name />.
      </p>
    </div>

    @if (rows().length === 0 && refused().length === 0) {
      <div class="qt-card p-8 text-center">
        <qt-icon name="files" class="mx-auto h-12 w-12 qt-text-secondary/50" />
        <h3 class="mt-4 text-lg qt-text-brand">No Plugins Found</h3>
        <p class="mt-2 qt-text-small">
          No plugins are currently installed. Browse npm to find and install plugins.
        </p>
        <button type="button" class="mt-4 qt-button-primary" (click)="browseAsked.emit()">Browse Plugins</button>
      </div>
    } @else {
      <div class="qt-card-grid-auto">
        @for (row of rows(); track row.plugin.name) {
          @let plugin = row.plugin;
          <qt-settings-card [title]="plugin.title" [subtitle]="plugin.name" [badges]="row.badges">
            <button
              qtSettingsCardHeaderExtra
              type="button"
              role="switch"
              class="relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 qt-focus-ring focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed"
              [class]="plugin.enabled ? 'qt-bg-primary' : 'qt-toggle-off'"
              [disabled]="toggling().has(plugin.name)"
              [attr.aria-checked]="plugin.enabled"
              [attr.aria-label]="'Enable ' + plugin.name"
              (click)="toggled.emit(plugin)"
            >
              <span
                class="pointer-events-none inline-block h-5 w-5 transform rounded-full qt-bg-default shadow ring-0 transition duration-200 ease-in-out"
                [class]="plugin.enabled ? 'translate-x-5' : 'translate-x-0'"
              ></span>
            </button>

            <div class="flex items-center gap-2 mt-2">
              @if (plugin.hasConfigSchema) {
                <button
                  type="button"
                  class="qt-button-ghost qt-button-sm flex items-center gap-1"
                  (click)="settingsAsked.emit(plugin)"
                >
                  <qt-icon name="settings" class="w-4 h-4" />
                  Settings
                </button>
              }
              @if (row.removable) {
                <button
                  type="button"
                  class="qt-button-secondary qt-button-sm hover:qt-text-destructive"
                  [disabled]="busyPackage() === plugin.name"
                  (click)="uninstall(plugin.packageName || plugin.name, plugin.source, plugin.title)"
                >
                  {{ busyPackage() === plugin.name ? 'Removing...' : 'Uninstall' }}
                </button>
              }
            </div>

            @if (plugin.capabilities.length > 0) {
              <div class="flex flex-wrap gap-1.5 mt-2">
                @for (capability of plugin.capabilities; track capability) {
                  <span class="qt-badge-capability">{{ capability }}</span>
                }
              </div>
            }

            <!-- Switched on, but its module did not load: it provides nothing (#586). -->
            @if (row.loadErrors.length > 0) {
              <div class="mt-2">
                <p class="qt-text-small qt-text-destructive">Switched on, but it failed to report for duty:</p>
                @for (message of row.loadErrors; track message) {
                  <p class="qt-text-small qt-text-destructive mt-1">{{ message }}</p>
                }
              </div>
            }

            <!-- What a registry refused of this plugin. -->
            @for (message of plugin.registryErrors ?? []; track message) {
              <p class="qt-text-small qt-text-destructive mt-2">{{ message }}</p>
            }

            <!-- Scan error for a kept plugin whose files could not be read on reload (#1465). -->
            @for (message of row.scanErrors; track message) {
              <p class="qt-text-small qt-text-destructive mt-2">{{ message }}</p>
            }
          </qt-settings-card>
        }

        @for (row of refused(); track row.name) {
          <qt-settings-card [title]="row.packageName" [subtitle]="row.subtitle" [badges]="row.badges">
            <p class="qt-text-small qt-text-destructive mt-2">{{ row.error }}</p>
            @if (row.source; as source) {
              @if (row.removable) {
                <div class="flex items-center gap-2 mt-2">
                  <button
                    type="button"
                    class="qt-button-secondary qt-button-sm hover:qt-text-destructive"
                    [disabled]="busyPackage() === row.packageName"
                    (click)="uninstall(row.packageName, source, row.packageName)"
                  >
                    {{ busyPackage() === row.packageName ? 'Removing...' : 'Uninstall' }}
                  </button>
                </div>
              }
            }
          </qt-settings-card>
        }
      </div>
    }
  `,
})
export class InstalledPlugins {
  readonly plugins = input.required<readonly Plugin[]>();
  /** Plugins found on disk that did not load. */
  readonly loadFailures = input.required<readonly PluginLoadFailure[]>();
  /** The plugins whose switch is being saved. */
  readonly toggling = input.required<ReadonlySet<string>>();
  /** The package being installed or taken away. */
  readonly busyPackage = input.required<string | null>();

  readonly toggled = output<Plugin>();
  readonly settingsAsked = output<Plugin>();
  readonly uninstallAsked = output<PluginToUninstall>();
  readonly browseAsked = output<void>();

  private readonly partitionedFailures = computed(() =>
    partitionPluginLoadFailures(this.plugins(), this.loadFailures()),
  );

  protected readonly rows = computed(() => {
    const byPlugin = this.partitionedFailures().byPlugin;
    return [...this.plugins()]
      .sort((a, b) => compareTitles(a.title, b.title))
      .map((plugin) => {
        const loadErrors = plugin.enabled ? pluginLoadErrors(plugin) : [];
        const scanErrors = (byPlugin.get(plugin.name) ?? []).map((failure) => failure.error);
        const standing: SettingsCardBadge =
          loadErrors.length > 0
            ? { text: 'Failed to load', variant: 'destructive' }
            : plugin.enabled
              ? { text: 'Enabled', variant: 'success' }
              : { text: 'Disabled', variant: 'muted' };
        const badges: SettingsCardBadge[] = [
          { text: `v${plugin.version}`, variant: 'muted' },
          sourceBadge(plugin.source),
          standing,
        ];
        return { plugin, loadErrors, scanErrors, badges, removable: canUninstall(plugin.source) };
      });
  });

  protected readonly refused = computed(() =>
    this.partitionedFailures().unloaded.map((failure) => {
      const packageName = failure.packageName || failure.name;
      const badges: SettingsCardBadge[] = [
        ...(failure.source ? [sourceBadge(failure.source)] : []),
        { text: 'Not loaded', variant: 'destructive' },
      ];
      return {
        name: failure.name,
        packageName,
        subtitle: failure.name === packageName ? undefined : failure.name,
        error: failure.error,
        source: failure.source,
        removable: canUninstall(failure.source),
        badges,
      };
    }),
  );

  protected uninstall(packageName: string, source: PluginSource, title: string): void {
    this.uninstallAsked.emit({ packageName, source, title });
  }
}
