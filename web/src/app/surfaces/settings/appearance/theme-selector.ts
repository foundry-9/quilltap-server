import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { injectMutation } from '@tanstack/angular-query';

import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';

import { apiFetchBlob, triggerDownload } from '../../../data/file-download';
import { ThemeService } from '../../../theme/theme.service';
import { BrandName } from '../../../ui/brand-name';
import { Icon } from '../../../ui/icon';
import { WorkspaceService } from '../../../workspace/workspace.service';
import { RefusedThemes } from './refused-themes';
import { StatusMessage, type Status } from './status-message';
import { ThemeCard } from './theme-card';
import { ThemePreviewModal } from './theme-preview-modal';

/** The preview's name for the built-in default, which has no id of its own. */
const DEFAULT_PREVIEW_ID = 'default';

/**
 * The themes as cards to choose from: the default, the installed bundles, then
 * any theme that was found but refused. The port of `ThemeSelector`
 * (`components/settings/appearance/ThemeSelector.tsx`). A card's Preview opens
 * the one full-page preview; a `.qtap-theme` bundle is installed from a file,
 * exported and uninstalled here; "Design a theme" opens Calliope's Atelier.
 */
@Component({
  selector: 'qt-theme-selector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BrandName, Icon, RefusedThemes, StatusMessage, ThemeCard, ThemePreviewModal],
  // A block, not `contents`: its parent spaces its children with margins, which a `contents` box cannot take.
  host: { class: 'block' },
  template: `
    <section class="border-t qt-border-default pt-8">
      <div class="flex items-center justify-between mb-2">
        <h2 class="qt-heading-3 qt-text">Theme</h2>
        <div class="flex items-center gap-2">
          <button type="button" class="qt-button-secondary qt-button-sm flex items-center gap-1.5" (click)="openAtelier()">
            <qt-icon name="themes" class="w-4 h-4" />
            Design a theme
          </button>
          <button
            type="button"
            class="qt-button-secondary qt-button-sm flex items-center gap-1.5"
            [disabled]="installing()"
            (click)="file.click()"
          >
            @if (installing()) {
              <div class="qt-spinner w-3 h-3"></div>
              Installing...
            } @else {
              <qt-icon name="plus" class="w-4 h-4" />
              Install Theme
            }
          </button>
        </div>
        <!-- Not drawn, and worked by the button above it, whose words it borrows as its name. -->
        <input #file type="file" aria-label="Install Theme" accept=".qtap-theme,.zip" class="hidden" (change)="install($event)" />
      </div>

      <p class="qt-text-secondary mb-4">
        Select a theme to customize the colors and appearance of <qt-brand-name />.
        @if (theme.availableThemes().length === 0) {
          <span class="block mt-1 qt-text-small">
            Upload .qtap-theme bundles, or browse a registry below, to see more options here.
          </span>
        }
      </p>

      @if (status(); as shown) {
        <qt-theme-status [status]="shown" alertClass="mb-4" (dismissed)="status.set(null)" />
      }

      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <qt-theme-card
          [theme]="null"
          [active]="theme.activeThemeId() === null"
          (selected)="wear(null)"
          (previewed)="previewId.set(defaultPreviewId)"
        />
        @for (item of theme.availableThemes(); track item.id) {
          <qt-theme-card
            [theme]="item"
            [active]="theme.activeThemeId() === item.id"
            (selected)="wear(item.id)"
            (previewed)="previewId.set(item.id)"
          />
        }
      </div>

      <qt-refused-themes [refused]="theme.refusedThemes()" (uninstalled)="uninstall($event)" />

      @if (theme.availableThemes().length === 0) {
        <div class="mt-4 border qt-border-default rounded-lg p-4 qt-bg-muted">
          <div class="flex items-start gap-3">
            <qt-icon name="info" class="w-5 h-5 qt-text-secondary flex-shrink-0 mt-0.5" />
            <div>
              <p class="qt-text-small">
                Additional themes can be added by uploading
                <code class="qt-code-inline">.qtap-theme</code> bundle files, or from a theme registry below.
              </p>
            </div>
          </div>
        </div>
      }

      @if (previewOpen()) {
        <qt-theme-preview-modal
          [theme]="previewTheme()"
          [active]="previewIsActive()"
          (closed)="previewId.set(null)"
          (applied)="wear(previewTheme()?.id ?? null)"
          (uninstalled)="uninstallPreviewed()"
          (exported)="exportPreviewed()"
        />
      }
    </section>
  `,
})
export class ThemeSelector {
  protected readonly theme = inject(ThemeService);
  private readonly workspace = inject(WorkspaceService);

  protected readonly status = signal<Status | null>(null);
  /** The theme whose preview is open; null when none is. */
  protected readonly previewId = signal<string | null>(null);
  protected readonly defaultPreviewId = DEFAULT_PREVIEW_ID;

  protected readonly previewTheme = computed(() => {
    const id = this.previewId();
    return id && id !== DEFAULT_PREVIEW_ID ? (this.theme.availableThemes().find((item) => item.id === id) ?? null) : null;
  });
  /** A preview naming a theme that has left the list is closed (#285). */
  protected readonly previewOpen = computed(() => this.previewId() === DEFAULT_PREVIEW_ID || this.previewTheme() !== null);
  protected readonly previewIsActive = computed(() => this.theme.activeThemeId() === (this.previewTheme()?.id ?? null));

  /** From the choice of a file until the theme list has been read again. */
  protected readonly installing = signal(false);
  private readonly installer = injectMutation(() => ({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append('theme', file);
      return apiFetch<{ themeId?: string }>('/api/v1/themes?action=install', { method: 'POST', body });
    },
  }));
  private readonly uninstaller = injectMutation(() => ({
    mutationFn: (themeId: string) => apiFetch<{ message?: string }>(`/api/v1/themes/${themeId}`, { method: 'DELETE' }),
  }));

  protected wear(themeId: string | null): void {
    void this.theme.setTheme(themeId);
  }

  protected openAtelier(): void {
    this.workspace.openTab('theme-editor');
  }

  protected async install(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    this.installing.set(true);
    this.status.set(null);
    try {
      const result = await this.installer.mutateAsync(file);
      this.status.set({ message: `Theme "${result.themeId}" installed successfully`, type: 'success' });
      await this.theme.refreshThemes();
    } catch (error) {
      this.status.set({
        // The server's refusal speaks for itself; a dropped upload says so.
        message: error instanceof ApiFetchError ? apiErrorMessage(error, 'Installation failed') : 'Failed to upload theme file',
        type: 'error',
      });
    } finally {
      this.installing.set(false);
      // So the same file can be chosen again
      input.value = '';
    }
  }

  protected async uninstall(themeId: string): Promise<void> {
    try {
      const result = await this.uninstaller.mutateAsync(themeId);
      this.status.set({ message: result.message || 'Theme uninstalled successfully', type: 'success' });
      // The worn theme is gone: back to the default
      if (this.theme.activeThemeId() === themeId) this.wear(null);
      // The removed theme can no longer be previewed (#285)
      this.previewId.update((current) => (current === themeId ? null : current));
      await this.theme.refreshThemes();
    } catch (error) {
      this.status.set({
        message: error instanceof ApiFetchError ? apiErrorMessage(error, 'Uninstall failed') : 'Failed to uninstall theme',
        type: 'error',
      });
    }
  }

  protected uninstallPreviewed(): void {
    const theme = this.previewTheme();
    if (theme) void this.uninstall(theme.id);
  }

  protected async exportPreviewed(): Promise<void> {
    const theme = this.previewTheme();
    if (!theme) return;
    try {
      const bundle = await apiFetchBlob(`/api/v1/themes/${theme.id}?action=export`);
      await triggerDownload(bundle, `${theme.id}.qtap-theme`);
    } catch (error) {
      this.status.set({
        message: error instanceof ApiFetchError ? apiErrorMessage(error, 'Export failed') : 'Failed to export theme',
        type: 'error',
      });
    }
  }
}
