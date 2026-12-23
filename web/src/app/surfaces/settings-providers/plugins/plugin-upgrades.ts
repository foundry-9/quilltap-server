import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { isInstallableUpgrade, type PluginUpdateCheckFailure, type PluginUpgrade } from '@/lib/ui/plugins';

import { Icon } from '../../../ui/icon';
import { SettingsCard, SettingsCardHeaderExtra, type SettingsCardBadge } from '../../../ui/settings-card';

/** Where the update check stands. */
export interface UpdateCheckState {
  /** A check is in flight, the first or a later one. */
  checking: boolean;
  /** No check has answered yet. */
  waiting: boolean;
  /** The check itself failed, and there is no earlier answer to show. */
  failed: boolean;
  lastChecked: string | null;
}

/**
 * The Plugins card's Upgrades view: newer versions on npm, what each needs,
 * and the plugins npm could not be asked about. From `PluginsTab`
 * (`components/settings/plugins-tab.tsx`). A version this Quilltap cannot run
 * is listed, not offered (#577); a plugin that could not be checked is never
 * called up to date (#587).
 */
@Component({
  selector: 'qt-plugin-upgrades',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, SettingsCard, SettingsCardHeaderExtra],
  host: { class: 'block space-y-4' },
  template: `
    <div class="flex items-start justify-between gap-4">
      <div>
        <h2 class="qt-heading-4 mb-2">Available Upgrades</h2>
        <p class="qt-text-small">
          Review and upgrade plugins that have newer versions available. Breaking changes require manual confirmation before upgrading.
        </p>
      </div>
      <button
        type="button"
        class="qt-button-secondary flex items-center gap-2 flex-shrink-0"
        [disabled]="check().checking"
        (click)="checkAsked.emit()"
      >
        @if (check().checking) {
          <div class="qt-spinner-sm"></div>
          <ng-container>Checking...</ng-container>
        } @else {
          <qt-icon name="refresh" class="w-4 h-4" />
          <ng-container>Check for Updates</ng-container>
        }
      </button>
    </div>

    @if (lastChecked(); as when) {
      <p class="qt-text-small qt-text-secondary">Last checked: {{ when }}</p>
    }

    @if (anyBreaking()) {
      <div class="qt-alert-warning flex items-start gap-3">
        <qt-icon name="alert-triangle" class="w-5 h-5 flex-shrink-0 mt-0.5" />
        <div>
          <h4 class="qt-text-label">Breaking Changes Available</h4>
          <p class="qt-text-small mt-1">
            Some upgrades include major version changes that may contain breaking changes. Review the changelog before upgrading these plugins.
          </p>
        </div>
      </div>
    }

    @if (failures().length > 0) {
      <div class="qt-alert-warning flex items-start gap-3">
        <qt-icon name="alert-triangle" class="w-5 h-5 flex-shrink-0 mt-0.5" />
        <div>
          <h4 class="qt-text-label">Some Plugins Could Not Be Checked</h4>
          <p class="qt-text-small mt-1">
            npm would not answer for these, so whether a newer version waits for them is anyone's guess. Try Check for Updates again presently.
          </p>
          <ul class="mt-1">
            @for (failure of failures(); track failure.packageName) {
              <li class="qt-text-small mt-1">
                <strong>{{ failure.pluginTitle }}</strong> (v{{ failure.currentVersion }}): {{ failure.error }}
              </li>
            }
          </ul>
        </div>
      </div>
    }

    @if (check().waiting) {
      <div class="qt-loading-state py-12">
        <div class="flex items-center gap-3">
          <div class="qt-spinner w-6 h-6"></div>
          <p class="qt-text-secondary">Checking for updates...</p>
        </div>
      </div>
    } @else if (check().failed) {
      <div class="qt-card p-8 text-center">
        <qt-icon name="alert-triangle" class="mx-auto h-12 w-12 qt-text-warning" />
        <h3 class="mt-4 text-lg qt-text-brand">The Update Check Went Astray</h3>
        <p class="mt-2 qt-text-small">
          The check could not be completed, so nothing can be said of newer versions just now. Try Check for Updates again presently.
        </p>
      </div>
    } @else if (rows().length > 0) {
      <div class="qt-card-grid-auto">
        @for (row of rows(); track row.upgrade.packageName) {
          @let upgrade = row.upgrade;
          <qt-settings-card [title]="upgrade.pluginTitle" [subtitle]="upgrade.packageName" [badges]="row.badges">
            <button
              qtSettingsCardHeaderExtra
              type="button"
              class="qt-button-sm"
              [class]="upgrade.isNonBreaking ? 'qt-button-primary' : 'qt-button-warning'"
              [disabled]="!row.installable || upgrading() !== null"
              (click)="upgradeAsked.emit(upgrade)"
            >
              {{ upgrading() === upgrade.packageName ? 'Upgrading...' : 'Upgrade' }}
            </button>

            <div class="flex items-center gap-2 mt-2">
              <span class="qt-badge-secondary font-mono text-xs">v{{ upgrade.currentVersion }}</span>
              <qt-icon name="arrow-right" class="w-4 h-4 qt-text-secondary" />
              <span class="font-mono text-xs" [class]="upgrade.isNonBreaking ? 'qt-badge-success' : 'qt-badge-warning'">v{{ upgrade.latestVersion }}</span>
            </div>

            @if (upgrade.needsQuilltapVersion) {
              <p class="qt-text-small qt-text-warning mt-2">
                Needs a newer Quilltap ({{ upgrade.needsQuilltapVersion }}); it waits in the vestibule until then.
              </p>
            }
            @if (upgrade.builtForOlderContract) {
              <p class="qt-text-small qt-text-warning mt-2">
                {{ upgrade.builtForOlderContract }} Until its author does, it cannot be installed.
              </p>
            }
            @if (upgrade.newerNeedsQuilltap; as newer) {
              <p class="qt-text-small qt-text-secondary mt-2">
                Version {{ newer.version }} needs a newer Quilltap ({{ newer.needsQuilltapVersion }}).
              </p>
            }
            @if (upgrade.pluginDescription) {
              <p class="qt-text-small mt-2 line-clamp-2">{{ upgrade.pluginDescription }}</p>
            }

            <div class="flex items-center gap-3 mt-3 qt-text-small">
              @for (link of row.links; track link.label) {
                <a
                  [href]="link.href"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="qt-text-secondary hover:qt-text inline-flex items-center gap-1"
                >
                  {{ link.label }}
                  <qt-icon name="external-link" class="w-3 h-3" />
                </a>
              }
            </div>
          </qt-settings-card>
        }
      </div>
    } @else if (failures().length === 0) {
      <div class="qt-card p-8 text-center">
        <qt-icon name="check-circle" class="mx-auto h-12 w-12 qt-text-success" />
        <h3 class="mt-4 text-lg qt-text-brand">All Plugins Up to Date</h3>
        <p class="mt-2 qt-text-small">All installed plugins are running the latest version.</p>
      </div>
    }
  `,
})
export class PluginUpgrades {
  readonly upgrades = input.required<readonly PluginUpgrade[]>();
  readonly failures = input.required<readonly PluginUpdateCheckFailure[]>();
  readonly check = input.required<UpdateCheckState>();
  /** The package being upgraded. */
  readonly upgrading = input.required<string | null>();

  readonly checkAsked = output<void>();
  readonly upgradeAsked = output<PluginUpgrade>();

  protected readonly lastChecked = computed(() => {
    const at = this.check().lastChecked;
    return at ? new Date(at).toLocaleString() : null;
  });
  protected readonly anyBreaking = computed(() =>
    this.upgrades().some((upgrade) => isInstallableUpgrade(upgrade) && !upgrade.isNonBreaking),
  );
  protected readonly rows = computed(() =>
    this.upgrades().map((upgrade) => {
      const badges: SettingsCardBadge[] = [
        upgrade.isNonBreaking ? { text: 'Update', variant: 'success' } : { text: 'Breaking', variant: 'warning' },
      ];
      return {
        upgrade,
        installable: isInstallableUpgrade(upgrade),
        badges,
        links: [
          { label: 'Repository', href: upgrade.repository },
          { label: 'Changelog', href: upgrade.changelogUrl },
          { label: 'npm', href: upgrade.npmUrl },
        ].filter((link) => !!link.href),
      };
    }),
  );
}
