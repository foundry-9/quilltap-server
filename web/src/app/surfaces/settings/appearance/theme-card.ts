import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { getContrastingTextColor, getMutedTextColor, getSourceBadge } from '@/lib/ui/theme/contrast';
import type { ThemeSummary } from '@/lib/ui/theme/types';

import { injectThemeHeadingFonts } from '../../../theme/theme-heading-fonts';
import { ThemeService } from '../../../theme/theme.service';
import { BrandName } from '../../../ui/brand-name';
import { Icon } from '../../../ui/icon';

/**
 * One theme in the picker, dressed in its own colours, its name in its heading
 * font. Only the name: the picker loads a single cut of that font, which may be
 * too light for small text. The whole card chooses the theme; its Preview button
 * asks the picker for the full-page preview. `theme` is null for the default theme.
 */
@Component({
  selector: 'qt-theme-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BrandName, Icon],
  host: { class: 'contents' },
  template: `
    <div
      class="relative flex flex-col items-start p-4 rounded-lg border-2 transition-all text-left w-full overflow-hidden"
      [class]="stateClasses()"
      [style.background-color]="background()"
      [style.color]="ink()"
    >
      <!-- The clickable area that chooses the theme -->
      <button
        type="button"
        class="absolute inset-0 w-full h-full cursor-pointer"
        [attr.aria-label]="'Select ' + name() + ' theme'"
        [disabled]="disabled()"
        (click)="selected.emit()"
      ></button>

      <div class="font-semibold text-base" [style.color]="ink()" [style.font-family]="summary()?.headingFont?.family || null">{{ name() }}</div>

      @if (theme(); as worn) {
        @if (worn.description) {
          <div class="text-sm mt-1 line-clamp-2" [style.color]="muted()" [style.--qt-brand-fg]="ink()">{{ worn.description }}</div>
        }
      } @else {
        <div class="text-sm mt-1 line-clamp-2" [style.color]="muted()" [style.--qt-brand-fg]="ink()">
          The default <qt-brand-name /> theme with a clean, professional appearance
        </div>
      }

      <!-- Source and mode badges, and the preview button -->
      <div class="flex flex-wrap items-center justify-between gap-2 w-full mt-3">
        <div class="flex flex-wrap items-center gap-1">
          @if (badge(); as label) {
            <span
              class="inline-flex items-center px-2 py-0.5 rounded qt-text-label-xs"
              [style.background-color]="ink() + '15'"
              [style.color]="ink()"
              >{{ label }}</span
            >
          }
          <!-- Every theme supports light -->
          <span
            class="inline-flex items-center px-2 py-0.5 rounded qt-text-label-xs"
            [style.background-color]="ink() + '15'"
            [style.color]="ink()"
          >
            <qt-icon name="sun" class="w-3 h-3 mr-1" />
            Light
          </span>
          @if (theme()?.supportsDarkMode ?? true) {
            <span
              class="inline-flex items-center px-2 py-0.5 rounded qt-text-label-xs"
              [style.background-color]="ink() + '15'"
              [style.color]="ink()"
            >
              <qt-icon name="moon" class="w-3 h-3 mr-1" />
              Dark
            </span>
          }
        </div>

        <button
          type="button"
          class="relative z-10 inline-flex items-center px-2 py-1 rounded qt-text-label-xs transition-colors"
          [style.background-color]="ink() + '10'"
          [style.color]="ink()"
          (click)="previewed.emit()"
        >
          <qt-icon name="eye" class="w-3 h-3 mr-1" />
          Preview
        </button>
      </div>

      @if (active()) {
        <div
          class="absolute top-2 right-2 flex items-center gap-1 px-2 py-0.5 rounded qt-text-label-xs"
          [style.background-color]="activeBackground()"
          [style.color]="activeInk()"
        >
          <qt-icon name="check" class="w-3 h-3" />
          Active
        </div>
      }
    </div>
  `,
})
export class ThemeCard {
  /** The theme; null is the default. */
  readonly theme = input.required<ThemeSummary | null>();
  readonly active = input.required<boolean>();
  readonly disabled = input(false);

  readonly selected = output<void>();
  /** The Preview button was clicked. */
  readonly previewed = output<void>();

  private readonly themes = inject(ThemeService);

  // Swatches and heading font come with the theme list; the default's are the
  // registry defaults, which the server resolves for its list entry.
  protected readonly summary = computed(() => this.theme() ?? this.themes.defaultTheme());
  protected readonly name = computed(() => this.theme()?.name ?? 'Default');
  protected readonly badge = computed(() => {
    const theme = this.theme();
    return theme ? (getSourceBadge(theme.source)?.label ?? null) : 'Built-in';
  });

  // The dark swatches: they tell themes apart better.
  private readonly swatches = computed(() => this.summary()?.previewColors?.dark);
  protected readonly background = computed(() => this.swatches()?.background || '#1a1a1a');
  protected readonly ink = computed(() => getContrastingTextColor(this.background()));
  protected readonly muted = computed(() => getMutedTextColor(this.background()));
  protected readonly activeBackground = computed(() => this.swatches()?.primary || '#22c55e');
  protected readonly activeInk = computed(() => getContrastingTextColor(this.activeBackground()));

  protected readonly stateClasses = computed(
    () =>
      `${this.active() ? 'qt-border-primary' : 'qt-border-default hover:qt-border-input'}${
        this.disabled() ? ' opacity-50 cursor-not-allowed' : ''
      }`,
  );

  constructor() {
    injectThemeHeadingFonts(() => [this.summary()]);
  }
}
