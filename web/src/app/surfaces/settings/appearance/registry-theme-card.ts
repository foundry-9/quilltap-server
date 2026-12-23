import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { RegistryTheme } from '@/lib/ui/theme/registry-browser';

import { Icon } from '../../../ui/icon';

/**
 * One theme a registry offers: the port of `RegistryThemeCard`
 * (`components/settings/appearance/components/ThemeBrowser.tsx`).
 */
@Component({
  selector: 'qt-registry-theme-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <div class="relative flex flex-col p-4 rounded-lg border-2 qt-border-default qt-bg-card transition-all hover:qt-border-input">
      <div class="font-semibold text-base qt-text">{{ theme().name }}</div>

      @if (theme().author) {
        <div class="qt-text-small qt-text-secondary mt-0.5">by {{ theme().author }}</div>
      }
      @if (theme().description) {
        <div class="text-sm qt-text-secondary mt-1 line-clamp-2">{{ theme().description }}</div>
      }

      @if (swatches(); as colors) {
        <div class="flex items-center gap-1.5 mt-3">
          @for (color of colors; track $index) {
            <div class="w-5 h-5 rounded-full border qt-border-default" [style.background-color]="color" [attr.title]="color"></div>
          }
        </div>
      }

      <!-- Version, badges, install -->
      <div class="flex items-center justify-between mt-3 pt-2 border-t qt-border-default">
        <div class="flex items-center gap-1.5">
          @if (theme().version) {
            <span class="qt-text-small qt-text-secondary">v{{ theme().version }}</span>
          }

          @if (theme().verified) {
            <span class="qt-badge inline-flex items-center gap-0.5 text-xs" title="Verified">
              <qt-icon name="shield" class="w-3 h-3" />
              Verified
            </span>
          } @else {
            <span
              class="qt-badge inline-flex items-center gap-0.5 text-xs opacity-60"
              title="Unverified - not cryptographically signed"
            >
              <qt-icon name="alert-triangle" class="w-3 h-3" />
              Unverified
            </span>
          }

          @if (!theme().compatible) {
            <span class="qt-badge inline-flex items-center gap-0.5 text-xs opacity-60" title="May not be compatible with this version">
              <qt-icon name="alert-circle" class="w-3 h-3" />
              Incompatible
            </span>
          }
        </div>

        @if (theme().installed) {
          <span class="qt-badge inline-flex items-center gap-1 text-xs">
            <qt-icon name="check" class="w-3 h-3" />
            Installed
          </span>
        } @else {
          <button
            type="button"
            class="qt-button-primary qt-button-sm flex items-center gap-1"
            [disabled]="installing() || !theme().compatible"
            (click)="installed.emit()"
          >
            @if (installing()) {
              <div class="qt-spinner w-3 h-3"></div>
              Installing...
            } @else {
              <qt-icon name="download" class="w-3.5 h-3.5" />
              Install
            }
          </button>
        }
      </div>
    </div>
  `,
})
export class RegistryThemeCard {
  readonly theme = input.required<RegistryTheme>();
  readonly installing = input.required<boolean>();
  /** Install was clicked. */
  readonly installed = output<void>();

  protected readonly swatches = computed(() => {
    const colors = this.theme().previewColors?.dark ?? this.theme().previewColors?.light;
    return colors ? [colors.background, colors.primary, colors.secondary, colors.accent] : null;
  });
}
