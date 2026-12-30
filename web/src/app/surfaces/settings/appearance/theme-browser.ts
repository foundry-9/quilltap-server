import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  filterRegistryThemes,
  type RegistryReach,
  type RegistrySource,
  type RegistryTheme,
  type UnusableRegistrySource,
} from '@/lib/ui/theme/registry-browser';

import { ThemeService } from '../../../theme/theme.service';
import { Icon } from '../../../ui/icon';
import { RegistryThemeCard } from './registry-theme-card';
import { StatusMessage, type Status } from './status-message';

const EMPTY_SOURCES: RegistrySource[] = [];
const EMPTY_UNUSABLE: UnusableRegistrySource[] = [];
const EMPTY_THEMES: RegistryTheme[] = [];
const EMPTY_REGISTRIES: RegistryReach[] = [];

/** A POST with a JSON body to one of the themes route's actions. */
const postJson = <T = unknown>(url: string, body: Record<string, string>) =>
  apiFetch<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

let nextBrowserId = 0;

/**
 * Browse, search and install themes from remote registries, and choose the
 * registries. It asks nothing of a registry until it is unfolded.
 */
@Component({
  selector: 'qt-theme-browser',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, RegistryThemeCard, StatusMessage],
  // A block, not `contents`: its parent spaces its children with margins, which a `contents` box cannot take.
  host: { class: 'block' },
  template: `
    <section class="border-t qt-border-default pt-8">
      <div class="flex items-center justify-between mb-2">
        <button
          type="button"
          class="flex items-center gap-2 qt-heading-3 qt-text hover:qt-text/80 transition-colors"
          (click)="expanded.set(!expanded())"
        >
          <qt-icon name="chevron-right" class="w-5 h-5 transition-transform" [class.rotate-90]="expanded()" />
          Browse Themes
        </button>

        @if (expanded()) {
          <button
            type="button"
            class="qt-button-secondary qt-button-sm flex items-center gap-1.5"
            [disabled]="refresher.isPending()"
            (click)="refresh()"
          >
            @if (refresher.isPending()) {
              <div class="qt-spinner w-3 h-3"></div>
              Refreshing...
            } @else {
              <qt-icon name="refresh" class="w-4 h-4" />
              Refresh
            }
          </button>
        }
      </div>

      @if (!expanded()) {
        <p class="qt-text-secondary qt-text-small">Discover and install themes from remote registries.</p>
      } @else {
        <div class="space-y-4 mt-4">
          @if (status(); as shown) {
            <qt-theme-status [status]="shown" (dismissed)="status.set(null)" />
          }

          <div class="relative">
            <qt-icon name="search" class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 qt-text-secondary pointer-events-none" />
            <input
              type="text"
              aria-label="Search themes"
              placeholder="Search themes..."
              class="qt-input pl-10"
              [value]="search()"
              (input)="search.set(valueOf($event))"
            />
          </div>

          @if (registry.isPending()) {
            <div class="qt-loading-state py-12">
              <div class="qt-spinner"></div>
              <span class="ml-2 qt-text-small qt-text-secondary">Loading registry themes...</span>
            </div>
          } @else if (registryError(); as message) {
            <div class="qt-alert qt-alert-error text-sm">
              <p class="font-medium">Failed to load registry themes</p>
              <p class="qt-text-small mt-1">{{ message }}</p>
            </div>
          } @else if (shownThemes().length === 0) {
            @if (themes().length === 0 && failedRegistries().length === 0) {
              <div class="text-center py-8 qt-text-secondary">
                <p>
                  No themes available from configured registries.
                  <br />
                  <span class="qt-text-small">Add a registry source below, or refresh to check for updates.</span>
                </p>
              </div>
            } @else if (themes().length > 0) {
              <div class="text-center py-8 qt-text-secondary">
                <p>No themes match your search.</p>
              </div>
            }
          } @else {
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              @for (item of shownThemes(); track item.registryUrl + ':' + item.id) {
                <qt-registry-theme-card [theme]="item" [installing]="installing().has(item.id)" (installed)="install(item)" />
              }
            </div>
          }

          @if (!registry.isPending() && !registryError() && failedRegistries().length > 0) {
            <p class="qt-text-small qt-text-secondary">
              Could not reach {{ failedRegistrySummary() }}.
            </p>
          }

          <!-- Sources -->
          <div class="border-t qt-border-default pt-4 mt-4">
            <div class="flex items-center flex-wrap gap-2">
              <span class="qt-text-label">Sources:</span>

              @if (sourcesQuery.isPending()) {
                <div class="qt-spinner w-3 h-3"></div>
              } @else if (sourcesQuery.isError() && !sourcesQuery.data()) {
                <span class="qt-text-small qt-text-destructive">The list of theme registries could not be read.</span>
              } @else if (sources().length > 0 || unusableSources().length > 0) {
                @for (source of sources(); track source.name) {
                  <span class="inline-flex items-center gap-1.5 px-2 py-1 rounded-md qt-bg-accent text-sm qt-text-on-accent">
                    {{ source.name }}
                    @if (source.enabled) {
                      <qt-icon name="check" class="w-3.5 h-3.5" style="color: var(--color-success)" />
                    } @else {
                      <qt-icon name="ban" class="w-3.5 h-3.5 qt-text-secondary" />
                    }
                    <button
                      type="button"
                      class="ml-0.5 qt-text-secondary hover:qt-text-destructive transition-colors"
                      [attr.title]="'Remove ' + source.name"
                      [attr.aria-label]="'Remove ' + source.name"
                      (click)="removeSource(source.name)"
                    >
                      <qt-icon name="close" class="w-3 h-3" />
                    </button>
                  </span>
                }
                @for (row of unusableSources(); track $index) {
                  @if (row.name; as badName) {
                    <span class="inline-flex items-center gap-1.5 px-2 py-1 rounded-md qt-bg-muted text-sm qt-text-destructive">
                      {{ badName }} (unusable)
                      <button
                        type="button"
                        class="ml-0.5 qt-text-secondary hover:qt-text-destructive transition-colors"
                        [attr.title]="'Remove ' + badName"
                        [attr.aria-label]="'Remove ' + badName"
                        (click)="removeSource(badName)"
                      >
                        <qt-icon name="close" class="w-3 h-3" />
                      </button>
                    </span>
                  } @else {
                    <span class="inline-flex items-center gap-1.5 px-2 py-1 rounded-md qt-bg-muted text-sm qt-text-destructive">
                      Unnamed entry (unusable — edit sources.json to fix or remove)
                    </span>
                  }
                }
              } @else {
                <span class="qt-text-small qt-text-secondary">No sources configured</span>
              }

              <span class="qt-text-secondary">|</span>

              <button
                type="button"
                class="qt-button-secondary qt-button-sm flex items-center gap-1"
                (click)="addingSource.set(!addingSource())"
              >
                <qt-icon name="plus" class="w-3.5 h-3.5" />
                Add Source
              </button>
            </div>

            @if (addingSource()) {
              <div class="mt-3 border qt-border-default rounded-lg p-4 qt-bg-card space-y-3">
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label class="block qt-text-label mb-1" [attr.for]="uid + '-source-name'">Name</label>
                    <input
                      [id]="uid + '-source-name'"
                      type="text"
                      placeholder="e.g. Community"
                      class="qt-input"
                      [value]="sourceName()"
                      (input)="sourceName.set(valueOf($event))"
                    />
                  </div>
                  <div>
                    <label class="block qt-text-label mb-1" [attr.for]="uid + '-source-url'">URL</label>
                    <input
                      [id]="uid + '-source-url'"
                      type="url"
                      placeholder="https://registry.example.com/themes"
                      class="qt-input"
                      [value]="sourceUrl()"
                      (input)="sourceUrl.set(valueOf($event))"
                    />
                  </div>
                </div>
                <div>
                  <label class="block qt-text-label mb-1" [attr.for]="uid + '-source-key'"
                    >Public Key <span class="qt-text-secondary font-normal">(optional)</span></label
                  >
                  <input
                    [id]="uid + '-source-key'"
                    type="text"
                    placeholder="For signature verification"
                    class="qt-input"
                    [value]="sourceKey()"
                    (input)="sourceKey.set(valueOf($event))"
                  />
                </div>
                <div class="flex items-center gap-2 justify-end">
                  <button type="button" class="qt-button-secondary qt-button-sm" (click)="closeSourceForm()">Cancel</button>
                  <button
                    type="button"
                    class="qt-button-primary qt-button-sm flex items-center gap-1.5"
                    [disabled]="sourceAdder.isPending() || !sourceName().trim() || !sourceUrl().trim()"
                    (click)="addSource()"
                  >
                    @if (sourceAdder.isPending()) {
                      <div class="qt-spinner w-3 h-3"></div>
                      Adding...
                    } @else {
                      Add Source
                    }
                  </button>
                </div>
              </div>
            }
          </div>
        </div>
      }
    </section>
  `,
})
export class ThemeBrowser {
  private readonly queryClient = inject(QueryClient);
  private readonly theme = inject(ThemeService);

  protected readonly uid = `qt-theme-browser-${++nextBrowserId}`;
  protected readonly expanded = signal(false);
  protected readonly search = signal('');
  /** The themes being installed, by id. */
  protected readonly installing = signal<ReadonlySet<string>>(new Set());
  protected readonly status = signal<Status | null>(null);

  protected readonly addingSource = signal(false);
  protected readonly sourceName = signal('');
  protected readonly sourceUrl = signal('');
  protected readonly sourceKey = signal('');

  // --- Reading -----------------------------------------------------------------

  protected readonly sourcesQuery = injectQuery(() => ({
    queryKey: queryKeys.themes.registrySources,
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<{ sources: RegistrySource[]; unusable?: UnusableRegistrySource[] }>('/api/v1/themes?action=registry-sources', { signal: abort }),
    enabled: this.expanded(),
  }));
  protected readonly registry = injectQuery(() => ({
    queryKey: queryKeys.themes.registry,
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<{ themes: RegistryTheme[]; registries?: RegistryReach[] }>('/api/v1/themes?action=registry', { signal: abort }),
    enabled: this.expanded(),
  }));

  protected readonly sources = computed(() => this.sourcesQuery.data()?.sources ?? EMPTY_SOURCES);
  protected readonly unusableSources = computed(() => this.sourcesQuery.data()?.unusable ?? EMPTY_UNUSABLE);
  protected readonly themes = computed(() => this.registry.data()?.themes ?? EMPTY_THEMES);
  protected readonly registries = computed(() => this.registry.data()?.registries ?? EMPTY_REGISTRIES);
  protected readonly failedRegistries = computed(() => this.registries().filter((r) => !r.ok));
  protected readonly failedRegistrySummary = computed(() =>
    this.failedRegistries()
      .map((r) => (r.error ? `${r.name} (${r.error})` : r.name))
      .join('; '),
  );
  protected readonly registryError = computed(() => {
    const error = this.registry.error();
    return error ? getErrorMessage(error, 'Failed to load themes') : null;
  });
  protected readonly shownThemes = computed(() => filterRegistryThemes(this.themes(), this.search()));

  // --- Writing -----------------------------------------------------------------

  protected readonly refresher = injectMutation(() => ({
    mutationFn: () =>
      apiFetch<{ message?: string; themeCount?: number; registries?: RegistryReach[] }>('/api/v1/themes?action=refresh', {
        method: 'POST',
      }),
  }));
  private readonly installer = injectMutation(() => ({
    mutationFn: ({ themeId, registryUrl }: { themeId: string; registryUrl: string }) =>
      postJson<{ version?: string }>('/api/v1/themes?action=install-registry', { themeId, registryUrl }),
  }));
  protected readonly sourceAdder = injectMutation(() => ({
    mutationFn: (body: Record<string, string>) => postJson('/api/v1/themes?action=add-source', body),
  }));
  private readonly sourceRemover = injectMutation(() => ({
    mutationFn: (name: string) => postJson('/api/v1/themes?action=remove-source', { name }),
  }));

  protected valueOf(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected async refresh(): Promise<void> {
    this.status.set(null);
    try {
      const result = await this.refresher.mutateAsync();
      await this.registry.refetch();
      const rows = result.registries ?? [];
      const failed = rows.filter((r) => !r.ok);
      if (failed.length === 0) {
        this.status.set({ message: 'Registry indexes refreshed successfully', type: 'success' });
      } else {
        const details = failed.map((r) => (r.error ? `${r.name} (${r.error})` : r.name)).join('; ');
        const rest = rows.length > failed.length ? ' The others were refreshed.' : '';
        this.status.set({
          message: `Could not refresh ${details}.${rest}`,
          type: 'error',
        });
      }
    } catch (error) {
      this.fail(error, 'Failed to refresh registries');
    }
  }

  protected async install({ id, registryUrl, version }: RegistryTheme): Promise<void> {
    this.installing.update((ids) => new Set(ids).add(id));
    this.status.set(null);
    try {
      const answer = await this.installer.mutateAsync({ themeId: id, registryUrl });
      const installedVersion = answer?.version ?? version ?? null;
      this.status.set({ message: `Theme "${id}" installed successfully`, type: 'success' });
      // Mark the theme as installed in the cached listing
      this.queryClient.setQueryData<{ themes: RegistryTheme[] }>(
        queryKeys.themes.registry,
        (listing) =>
          listing && {
            ...listing,
            themes: listing.themes.map((item) =>
              item.id === id ? { ...item, installed: true, installedVersion } : item,
            ),
          },
      );
      await this.theme.refreshThemes();
    } catch (error) {
      this.fail(error, 'Failed to install theme');
    } finally {
      this.installing.update((ids) => new Set([...ids].filter((other) => other !== id)));
    }
  }

  protected async addSource(): Promise<void> {
    const name = this.sourceName();
    const url = this.sourceUrl().trim();
    if (!name.trim() || !url) return;
    this.status.set(null);
    try {
      const body: Record<string, string> = { name: name.trim(), url };
      const publicKey = this.sourceKey().trim();
      if (publicKey) body['publicKey'] = publicKey;
      await this.sourceAdder.mutateAsync(body);
      this.status.set({ message: `Source "${name}" added successfully`, type: 'success' });
      this.closeSourceForm();
      await this.reread();
    } catch (error) {
      this.fail(error, 'Failed to add source');
    }
  }

  protected async removeSource(name: string): Promise<void> {
    this.status.set(null);
    try {
      await this.sourceRemover.mutateAsync(name);
      this.status.set({ message: `Source "${name}" removed`, type: 'success' });
      await this.reread();
    } catch (error) {
      this.fail(error, 'Failed to remove source');
    }
  }

  protected closeSourceForm(): void {
    this.addingSource.set(false);
    this.sourceName.set('');
    this.sourceUrl.set('');
    this.sourceKey.set('');
  }

  private async reread(): Promise<void> {
    await this.sourcesQuery.refetch();
    await this.registry.refetch();
  }

  private fail(error: unknown, fallback: string): void {
    this.status.set({ message: apiErrorMessage(error, fallback), type: 'error' });
  }
}
