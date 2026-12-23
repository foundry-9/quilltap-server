import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { getContrastingTextColor, getMutedTextColor, getSourceBadge } from '@/lib/ui/theme/contrast';
import type { ThemeSummary } from '@/lib/ui/theme/types';
import { compareTitles } from '@/lib/utils/title-sort';

import { ThemeService } from '../../../theme/theme.service';
import { BrandName } from '../../../ui/brand-name';
import { DialogService } from '../../../ui/dialog.service';
import { Icon } from '../../../ui/icon';
import { Modal } from '../../../ui/modal';
import { ThemeGalleryCell } from './theme-gallery-cell';
import { ThemeIconSheet } from './theme-icon-sheet';
import { injectThemePreview, type ThemePreviewCss } from './theme-preview';
import { ThemePreviewPanel } from './theme-preview-panel';

const byName = (a: { name: string }, b: { name: string }) => compareTitles(a.name, b.name);

/** The default theme injects nothing: its preview is the registry defaults alone. */
const DEFAULT_PREVIEW: ThemePreviewCss = { css: '', choices: {} };

/**
 * The full-page preview of a theme: a banner in the theme's own colours (with
 * a foreground computed to be legible on them), the sample elements in light
 * or dark, the theme's bundled pictures, and the icons it overrides. The port
 * of `ThemePreviewModal`
 * (`components/settings/appearance/components/ThemePreviewModal.tsx`).
 *
 * Mounted only while a preview is open, so each one starts in light.
 */
@Component({
  selector: 'qt-theme-preview-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BrandName, Icon, Modal, ThemeGalleryCell, ThemeIconSheet, ThemePreviewPanel],
  host: { class: 'contents' },
  template: `
    <qt-modal [open]="true" (closed)="closed.emit()" [title]="name()" maxWidth="full" [showCloseButton]="true" [dirty]="false">
      <div class="space-y-6">
        <!-- The banner, in the theme's colours -->
        <div class="rounded-lg p-5" [style.background-color]="bannerBackground()">
          <div class="flex flex-wrap items-start justify-between gap-4">
            <div class="min-w-0">
              <div class="text-2xl font-semibold" [style.color]="ink()">{{ name() }}</div>
              @if (theme(); as shown) {
                @if (shown.description) {
                  <div class="mt-1 text-sm max-w-2xl" [style.color]="muted()" [style.--qt-brand-fg]="ink()">{{ shown.description }}</div>
                }
              } @else {
                <div class="mt-1 text-sm max-w-2xl" [style.color]="muted()" [style.--qt-brand-fg]="ink()">
                  The default <qt-brand-name /> theme with a clean, professional appearance.
                </div>
              }
              @if (badge(); as label) {
                <span class="inline-flex items-center mt-2 px-2 py-0.5 rounded border qt-text-label-xs" [style]="chipStyle()">{{ label }}</span>
              }
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <div
                class="inline-flex rounded-md border overflow-hidden"
                [style.border-color]="ink() + '33'"
                role="group"
                aria-label="Preview color mode"
              >
                <button
                  type="button"
                  class="px-2.5 py-1 qt-text-label-xs inline-flex items-center gap-1"
                  [style.background-color]="mode() === 'light' ? ink() + '22' : 'transparent'"
                  [style.color]="ink()"
                  [attr.aria-pressed]="mode() === 'light'"
                  (click)="chosenMode.set('light')"
                >
                  <qt-icon name="sun" class="w-3.5 h-3.5" />
                  Light
                </button>
                @if (supportsDark()) {
                  <button
                    type="button"
                    class="px-2.5 py-1 qt-text-label-xs inline-flex items-center gap-1"
                    [style.background-color]="mode() === 'dark' ? ink() + '22' : 'transparent'"
                    [style.color]="ink()"
                    [attr.aria-pressed]="mode() === 'dark'"
                    (click)="chosenMode.set('dark')"
                  >
                    <qt-icon name="moon" class="w-3.5 h-3.5" />
                    Dark
                  </button>
                }
              </div>

              @if (removable()) {
                <button
                  type="button"
                  class="px-2 py-1 rounded border qt-text-label-xs inline-flex items-center gap-1"
                  [style]="chipStyle()"
                  title="Export as .qtap-theme"
                  (click)="exported.emit()"
                >
                  <qt-icon name="download" class="w-3.5 h-3.5" />
                  Export
                </button>
              }

              <!-- Bundle themes only, never the one worn -->
              @if (removable() && !active()) {
                <button
                  type="button"
                  class="px-2 py-1 rounded border qt-text-label-xs inline-flex items-center gap-1"
                  [style]="chipStyle()"
                  title="Uninstall theme"
                  (click)="confirmUninstall()"
                >
                  <qt-icon name="trash" class="w-3.5 h-3.5" />
                  Uninstall
                </button>
              }

              @if (active()) {
                <span class="px-2.5 py-1 rounded border qt-text-label-xs inline-flex items-center gap-1" [style]="chipStyle()">
                  <qt-icon name="check" class="w-3.5 h-3.5" />
                  Active
                </span>
              } @else {
                <button type="button" class="qt-button-primary qt-button-sm" (click)="applied.emit()">Apply</button>
              }
            </div>
          </div>
        </div>

        <!-- The sample elements -->
        <section>
          @if (preview(); as shown) {
            <qt-theme-preview-panel [compiledCss]="shown.css" [themeId]="themeId()" [mode]="mode()" [choices]="shown.choices" />
          } @else {
            @if (loaded.isLoading()) {
              <div class="qt-loading-state py-12">
                <div class="qt-spinner"></div>
                <span class="ml-2 qt-text-small">Loading theme preview...</span>
              </div>
            }
            @if (loaded.error(); as message) {
              <div class="qt-alert-error p-4 rounded-lg">
                <p class="font-medium">Failed to load theme preview</p>
                <p class="qt-text-small mt-1">{{ message }}</p>
              </div>
            }
          }
        </section>

        <!-- The pictures -->
        <section>
          <h3 class="qt-heading-4 mb-3">Bundled Images</h3>
          @if (images().length === 0) {
            <p class="qt-text-small qt-text-secondary">This theme bundles no preview images.</p>
          } @else {
            <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
              @for (image of images(); track image.src) {
                <qt-theme-gallery-cell [image]="image" />
              }
            </div>
          }
        </section>

        <!-- The icons -->
        <section>
          <h3 class="qt-heading-4 mb-1">Overridden Icons</h3>
          @if (icons().length === 0) {
            <p class="qt-text-small qt-text-secondary">This theme overrides no icons.</p>
          } @else if (preview(); as shown) {
            <qt-theme-icon-sheet [icons]="icons()" [themeId]="themeId()" [mode]="mode()" [choices]="shown.choices" />
          }
        </section>
      </div>
    </qt-modal>
  `,
})
export class ThemePreviewModal {
  /** The theme to preview; null is the built-in default. */
  readonly theme = input.required<ThemeSummary | null>();
  readonly active = input.required<boolean>();

  readonly closed = output<void>();
  /** Wear this theme. */
  readonly applied = output<void>();
  readonly exported = output<void>();
  /** The uninstall was confirmed. */
  readonly uninstalled = output<void>();

  private readonly themes = inject(ThemeService);
  private readonly dialogs = inject(DialogService);

  protected readonly themeId = computed(() => this.theme()?.id ?? 'default');
  protected readonly name = computed(() => this.theme()?.name ?? 'Default');
  protected readonly supportsDark = computed(() => this.theme()?.supportsDarkMode ?? true);
  /** The built-in default has no bundle, so it can be neither exported (#377) nor removed. */
  protected readonly removable = computed(() => this.theme()?.source === 'bundle');

  protected readonly loaded = injectThemePreview(() => this.theme()?.id ?? null);
  protected readonly preview = computed(() => (this.theme() ? this.loaded.preview() : DEFAULT_PREVIEW));

  protected readonly chosenMode = signal<'light' | 'dark'>('light');
  /** A theme without dark support is always shown light. */
  protected readonly mode = computed(() => (this.supportsDark() ? this.chosenMode() : 'light'));

  private readonly swatches = computed(() => (this.theme() ?? this.themes.defaultTheme())?.previewColors);
  protected readonly bannerBackground = computed(() => this.swatches()?.[this.mode()]?.background || '#1a1a1a');
  protected readonly ink = computed(() => getContrastingTextColor(this.bannerBackground()));
  protected readonly muted = computed(() => getMutedTextColor(this.bannerBackground()));
  protected readonly badge = computed(() => {
    const theme = this.theme();
    return theme ? (getSourceBadge(theme.source)?.label ?? null) : 'Built-in';
  });
  /** Chips on the banner take its computed foreground, so they stay legible. */
  protected readonly chipStyle = computed(() => ({
    'background-color': `${this.ink()}15`,
    color: this.ink(),
    'border-color': `${this.ink()}33`,
  }));

  // The registry sorts the pictures already; the icons arrive unsorted.
  protected readonly images = computed(() => [...this.loaded.images()].sort(byName));
  protected readonly icons = computed(() => [...this.loaded.icons()].sort(byName));

  // Destructive: ask first, as the plugin and refused-theme uninstalls do (#613).
  protected async confirmUninstall(): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: `Remove ${this.name()} from the wardrobe for good? Its files are deleted; to wear it again you must install it afresh.`,
      confirmLabel: 'Uninstall theme',
      tone: 'danger',
    });
    if (confirmed) this.uninstalled.emit();
  }
}
