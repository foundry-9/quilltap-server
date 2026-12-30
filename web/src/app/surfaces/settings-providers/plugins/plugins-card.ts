import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  downgradeRefusalMessage,
  isInstallableUpgrade,
  type NpmPlugin,
  type PackageActionResponse,
  type Plugin,
  type PluginLoadFailure,
  type PluginUpdateCheckFailure,
  type PluginUpgrade,
  type UpdateCheckResponse,
} from '@/lib/ui/plugins';

import { injectPlugins, pluginProblemCount } from '../../../data/plugins';
import { DialogService } from '../../../ui/dialog.service';
import { Icon } from '../../../ui/icon';
import { ToastService } from '../../../ui/toast.service';
import { BrowsePlugins } from './browse-plugins';
import { InstalledPlugins, type PluginToUninstall } from './installed-plugins';
import { PluginConfigModal } from './plugin-config-modal';
import { PluginUpgrades, type UpdateCheckState } from './plugin-upgrades';
import { UpgradeConfirmModal } from './upgrade-confirm-modal';

type PluginsView = 'installed' | 'upgrades' | 'browse';

const NO_PLUGINS: Plugin[] = [];
const NO_FAILURES: PluginLoadFailure[] = [];
const NO_UPGRADES: PluginUpgrade[] = [];
const NO_CHECK_FAILURES: PluginUpdateCheckFailure[] = [];
const JSON_HEADERS = { 'Content-Type': 'application/json' };

/**
 * The Plugins card: what is installed and its switches, newer versions, and npm
 * to install from.
 *
 * The registry and the update check are cached reads. Installing, upgrading
 * and uninstalling refresh every plugin list (`queryKeys.plugins.all`), the
 * attention strip's included; a switch re-reads only the registry, since it
 * changes no version (#283).
 */
@Component({
  selector: 'qt-plugins-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BrowsePlugins, Icon, InstalledPlugins, PluginConfigModal, PluginUpgrades, UpgradeConfirmModal],
  host: { class: 'contents' },
  template: `
    @if (registry.isPending()) {
      <div class="qt-loading-state py-12">
        <div class="flex items-center gap-3">
          <div class="qt-spinner w-6 h-6"></div>
          <p class="qt-text-secondary">Loading plugins...</p>
        </div>
      </div>
    } @else {
      <div class="space-y-6">
        @if (stats(); as counts) {
          <div class="qt-card p-4">
            <div class="grid grid-cols-2 md:grid-cols-5 gap-4">
              @for (figure of figures(counts); track figure.label) {
                <div>
                  <p class="qt-text-label">{{ figure.label }}</p>
                  <p class="qt-heading-2" [class]="figure.tone">{{ figure.count }}</p>
                </div>
              }
            </div>
          </div>
        }

        <div class="border-b qt-border-default">
          <div class="flex gap-4" role="group" aria-label="Plugin views">
            @for (choice of views(); track choice.view) {
              <button
                type="button"
                class="pb-2 px-1 qt-label transition-colors relative"
                [class]="view() === choice.view ? 'qt-text' : 'qt-text-secondary hover:qt-text'"
                [attr.aria-pressed]="view() === choice.view"
                (click)="view.set(choice.view)"
              >
                {{ choice.label }}
                @if (view() === choice.view) {
                  <span class="absolute bottom-0 left-0 right-0 h-0.5 qt-bg-primary"></span>
                }
              </button>
            }
          </div>
        </div>

        @switch (view()) {
          @case ('installed') {
            <qt-installed-plugins
              [plugins]="plugins()"
              [loadFailures]="loadFailures()"
              [toggling]="toggling()"
              [busyPackage]="busyPackage()"
              (toggled)="toggle($event)"
              (settingsAsked)="configuring.set($event)"
              (uninstallAsked)="uninstall($event)"
              (browseAsked)="view.set('browse')"
            />
          }
          @case ('upgrades') {
            <qt-plugin-upgrades
              [upgrades]="upgrades()"
              [failures]="checkFailures()"
              [check]="checkState()"
              [upgrading]="upgrading()"
              (checkAsked)="check.refetch()"
              (upgradeAsked)="askUpgrade($event)"
            />
          }
          @case ('browse') {
            <qt-browse-plugins
              [(query)]="searchWords"
              [results]="results()"
              [searching]="searcher.isPending()"
              [installed]="installedNames()"
              [busyPackage]="busyPackage()"
              (searchAsked)="search()"
              (installAsked)="install($event)"
            />
          }
        }

        <!-- Every plugin loads on install, since the one loader (#573). -->
        <div class="qt-alert-info">
          <div class="flex items-start gap-3">
            <qt-icon name="info" class="w-5 h-5 flex-shrink-0 mt-0.5" />
            <div>
              <h4 class="qt-text-label">Note about plugin changes</h4>
              <p class="qt-text-small mt-1">
                A plugin goes to work the moment it is installed, and switching one on or off takes effect at once; there is no need to stop the presses. A page already open in another tab may want a refresh before it notices the change.
              </p>
            </div>
          </div>
        </div>
      </div>
    }

    @if (configuring(); as plugin) {
      <qt-plugin-config-modal
        [pluginName]="plugin.name"
        [pluginTitle]="plugin.title"
        (saved)="refreshAll()"
        (closed)="configuring.set(null)"
      />
    }

    @if (confirming(); as offered) {
      <qt-upgrade-confirm-modal
        [upgrade]="offered"
        [upgrading]="upgrading() === offered.packageName"
        (confirmed)="upgrade(offered)"
        (closed)="confirming.set(null)"
      />
    }
  `,
})
export class PluginsCard {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);

  protected readonly view = signal<PluginsView>('installed');
  protected readonly toggling = signal<ReadonlySet<string>>(new Set());
  protected readonly busyPackage = signal<string | null>(null);
  protected readonly configuring = signal<Pick<Plugin, 'name' | 'title'> | null>(null);
  protected readonly upgrading = signal<string | null>(null);
  protected readonly confirming = signal<PluginUpgrade | null>(null);
  protected readonly searchWords = signal('');
  protected readonly results = signal<NpmPlugin[]>([]);

  protected readonly registry = injectPlugins<Plugin>();
  protected readonly plugins = computed(() => this.registry.data()?.plugins ?? NO_PLUGINS);
  /** Plugins that were found but refused at load (each gets a card with its reason). */
  protected readonly loadFailures = computed(
    () => (this.registry.data()?.errors as PluginLoadFailure[] | undefined) ?? NO_FAILURES,
  );
  protected readonly stats = computed(() => this.registry.data()?.stats ?? null);
  protected readonly installedNames = computed(() => new Set(this.plugins().map((plugin) => plugin.name)));

  protected readonly check = injectQuery(() => ({
    queryKey: queryKeys.plugins.upgrades(),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<UpdateCheckResponse>('/api/v1/plugins?action=check-upgrades', { signal }),
    // The check reaches npm; it runs once the list is on screen.
    enabled: !this.registry.isPending(),
  }));
  protected readonly upgrades = computed(() => this.check.data()?.upgrades ?? NO_UPGRADES);
  protected readonly checkFailures = computed(() => this.check.data()?.failed ?? NO_CHECK_FAILURES);
  protected readonly checkState = computed<UpdateCheckState>(() => ({
    checking: this.check.isFetching(),
    waiting: this.check.isPending(),
    failed: this.check.isError() && !this.check.data(),
    lastChecked: this.check.data()?.lastChecked ?? null,
  }));
  /** Only versions this Quilltap can install are counted; the rest are listed, not offered (#577). */
  private readonly installableCount = computed(() => this.upgrades().filter(isInstallableUpgrade).length);

  protected readonly views = computed<{ view: PluginsView; label: string }[]>(() => [
    { view: 'installed', label: 'Installed' },
    { view: 'upgrades', label: this.installableCount() > 0 ? `Upgrades (${this.installableCount()})` : 'Upgrades' },
    { view: 'browse', label: 'Browse npm' },
  ]);

  private readonly switcher = injectMutation(() => ({
    // The switch answers `pending` (202) when the choice was saved but the
    // server could not reload the plugins yet.
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) =>
      apiFetch<{ pending?: boolean; message?: string }>(`/api/v1/plugins/${encodeURIComponent(name)}`, {
        method: 'PUT',
        headers: JSON_HEADERS,
        body: JSON.stringify({ enabled }),
      }),
  }));
  protected readonly searcher = injectMutation(() => ({
    mutationFn: (query: string) =>
      apiFetch<{ results?: NpmPlugin[] }>('/api/v1/plugins?action=search', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ query, type: 'all' }),
      }),
  }));
  /** Install, upgrade and uninstall. An upgrade names the version it offered. */
  private readonly packages = injectMutation(() => ({
    mutationFn: ({ action, ...body }: { action: 'install' | 'uninstall'; packageName: string; version?: string }) =>
      apiFetch<PackageActionResponse>(`/api/v1/plugins?action=${action}`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      }),
  }));

  constructor() {
    this.sayWhenItFails(() => this.registry.error(), 'Failed to load plugins');
    this.sayWhenItFails(() => this.check.error(), 'Failed to check for upgrades');
  }

  protected figures(stats: { total: number; enabled: number; disabled: number }) {
    const upgrades = this.installableCount();
    // Refused by the scan, plus switched on and failed to load (#586).
    const errors = pluginProblemCount(this.registry.data());
    return [
      { label: 'Total Plugins', count: stats.total, tone: 'qt-text-brand' },
      { label: 'Enabled', count: stats.enabled, tone: 'qt-text-success' },
      { label: 'Upgrades', count: upgrades, tone: upgrades > 0 ? 'qt-text-warning' : 'qt-text-secondary' },
      { label: 'Disabled', count: stats.disabled, tone: 'qt-text-secondary' },
      { label: 'Errors', count: errors, tone: errors > 0 ? 'qt-text-destructive' : 'qt-text-secondary' },
    ];
  }

  protected async toggle({ name, enabled }: Plugin): Promise<void> {
    this.toggling.update((names) => new Set(names).add(name));
    try {
      const answer = await this.switcher.mutateAsync({ name, enabled: !enabled });
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.plugins.list() });
      if (answer?.pending) {
        this.toasts.info(answer.message || 'Your choice is saved. It takes effect when the plugins next load.');
      } else {
        this.toasts.success(!enabled ? 'Plugin enabled successfully' : 'Plugin disabled successfully');
      }
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to update plugin'));
    } finally {
      this.toggling.update((names) => new Set([...names].filter((one) => one !== name)));
    }
  }

  protected async search(): Promise<void> {
    if (this.searcher.isPending()) return;
    try {
      const found = await this.searcher.mutateAsync(this.searchWords().trim() || 'quilltap');
      this.results.set(found.results || []);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to search plugins'));
      this.results.set([]);
    }
  }

  protected async install(packageName: string): Promise<void> {
    this.busyPackage.set(packageName);
    try {
      const answer = await this.packages.mutateAsync({ action: 'install', packageName });
      if (answer.unchanged) {
        const installed = answer.plugin?.version ? `${packageName} ${answer.plugin.version}` : packageName;
        this.toasts.info(
          `${installed} is already on the shelf, and no fresher edition fit for this establishment exists. Not a cog was turned.`,
        );
      } else {
        this.toasts.success(answer.message || 'Plugin installed successfully!');
      }
      await this.refreshAll();
      this.view.set('installed');
    } catch (error) {
      this.toasts.error(downgradeRefusalMessage(error, packageName) ?? apiErrorMessage(error, 'Installation failed'));
    } finally {
      this.busyPackage.set(null);
    }
  }

  protected async uninstall({ packageName, source, title }: PluginToUninstall): Promise<void> {
    if (source === 'bundled' || source === 'included') {
      this.toasts.error('Cannot uninstall bundled plugins');
      return;
    }

    // Destructive: ask first (#613). A reinstall fetches the plugin anew, but
    // a development link or a version no longer published does not come back.
    const confirmed = await this.dialogs.confirm({
      body: `Send ${title} packing? Its saved settings stay behind, but the plugin itself must be installed afresh should you want it again — and a version no longer published cannot be fetched back.`,
      confirmLabel: 'Uninstall plugin',
      tone: 'danger',
    });
    if (!confirmed) return;

    this.busyPackage.set(packageName);
    try {
      const answer = await this.packages.mutateAsync({ action: 'uninstall', packageName });
      if (answer.pending) {
        this.toasts.info(
          answer.message ||
            "The plugin's files are removed, but the plugins could not be reloaded just now. It stops running at the next load.",
        );
      } else {
        this.toasts.success(answer.message || 'Plugin uninstalled successfully!');
      }
      await this.refreshAll();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Uninstall failed'));
    } finally {
      this.busyPackage.set(null);
    }
  }

  /** A breaking upgrade is asked about first. */
  protected askUpgrade(upgrade: PluginUpgrade): void {
    if (upgrade.isNonBreaking) void this.upgrade(upgrade);
    else this.confirming.set(upgrade);
  }

  protected async upgrade({ packageName, latestVersion, pluginTitle }: PluginUpgrade): Promise<void> {
    this.upgrading.set(packageName);
    try {
      await this.packages.mutateAsync({ action: 'install', packageName, version: latestVersion });
      this.toasts.success(`${pluginTitle} upgraded to v${latestVersion}`);
      // Drop it from the cached upgrade list at once, then re-read everything.
      this.queryClient.setQueryData<UpdateCheckResponse>(
        queryKeys.plugins.upgrades(),
        (previous) =>
          previous && { ...previous, upgrades: (previous.upgrades ?? []).filter((one) => one.packageName !== packageName) },
      );
      await this.refreshAll();
      this.confirming.set(null);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Upgrade failed'));
    } finally {
      this.upgrading.set(null);
    }
  }

  /** Re-read every plugin list (the registry, the upgrades, the attention strip). */
  protected refreshAll(): Promise<void> {
    return this.queryClient.invalidateQueries({ queryKey: queryKeys.plugins.all });
  }

  private sayWhenItFails(read: () => Error | null, fallback: string): void {
    effect(() => {
      const error = read();
      if (error) untracked(() => this.toasts.error(apiErrorMessage(error, fallback)));
    });
  }
}
