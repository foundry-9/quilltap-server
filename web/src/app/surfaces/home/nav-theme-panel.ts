import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import type { ColorMode } from '@/lib/themes/types';
import type { IconName } from '@/lib/icons/registry';
import type { ThemeSummary } from '@/lib/ui/theme/types';

import { injectThemeHeadingFonts } from '../../theme/theme-heading-fonts';
import { ThemeService } from '../../theme/theme.service';
import { Icon } from '../../ui/icon';
import { NavRailService } from '../../workspace/nav-rail.service';

/** Neutral swatches for a theme whose list entry carries none (before the list loads). */
const FALLBACK_SWATCH = { background: '#ffffff', primary: '#3b82f6', secondary: '#e5e7eb', accent: '#e5e7eb' };

const COLOR_MODE_OPTIONS: readonly { mode: ColorMode; label: string; icon: IconName }[] = [
  { mode: 'light', label: 'Light', icon: 'sun' },
  { mode: 'dark', label: 'Dark', icon: 'moon' },
  { mode: 'system', label: 'System', icon: 'monitor' },
];

const ROW_CLASS = 'w-full flex items-center gap-3 px-3 py-2 text-left transition-colors rounded-md';

function rowClass(active: boolean): string {
  return `${ROW_CLASS} ${active ? 'qt-bg-primary/10' : 'hover:qt-bg-muted'}`;
}

/**
 * One theme in the panel: its swatches, and its name in its own heading face.
 * The port of `ThemeOption` (`components/dashboard/nav-user-menu-theme.tsx`).
 */
@Component({
  selector: 'qt-nav-theme-option',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <button type="button" (click)="chosen.emit()" [class]="rowClass(active())" [style.border-left]="'3px solid ' + colors().primary">
      <div class="flex gap-0.5 flex-shrink-0">
        <div class="w-4 h-4 rounded-sm" [style.background-color]="colors().background" title="Background"></div>
        <div class="w-4 h-4 rounded-sm" [style.background-color]="colors().primary" title="Primary"></div>
        <div class="w-4 h-4 rounded-sm" [style.background-color]="colors().secondary" title="Secondary"></div>
      </div>
      <span class="text-sm qt-text-primary truncate flex-1 font-semibold" [style.font-family]="shown()?.headingFont?.family || null">{{ name() }}</span>
      @if (active()) {
        <qt-icon name="check" class="w-4 h-4 qt-text-brand flex-shrink-0" />
      }
    </button>
  `,
})
export class NavThemeOption {
  /** The theme, or null for the default. */
  readonly theme = input.required<ThemeSummary | null>();
  /** The default theme's list entry (its swatches come from the registry's defaults). */
  readonly defaultTheme = input.required<ThemeSummary | null>();
  readonly active = input.required<boolean>();
  readonly resolvedColorMode = input.required<'light' | 'dark'>();
  readonly chosen = output<void>();

  protected readonly rowClass = rowClass;
  protected readonly shown = computed(() => this.theme() ?? this.defaultTheme());
  protected readonly name = computed(() => this.theme()?.name ?? 'Default');
  protected readonly colors = computed(() => this.shown()?.previewColors?.[this.resolvedColorMode()] ?? FALLBACK_SWATCH);
}

/**
 * The contents of the rail's Theme panel: the default theme, the installed
 * ones, and the colour mode. The port of `NavUserMenuThemeContent`
 * (`components/dashboard/nav-user-menu-theme.tsx`). Choosing a theme closes
 * the panel; choosing a colour mode leaves it open.
 */
@Component({
  selector: 'qt-nav-theme-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NavThemeOption],
  host: { class: 'contents' },
  template: `
    @if (theme.isLoading()) {
      <div class="p-3 qt-text-small">Loading themes...</div>
    } @else {
      <div class="p-2 max-h-80 overflow-y-auto">
        <qt-nav-theme-option
          [theme]="null"
          [defaultTheme]="theme.defaultTheme()"
          [active]="theme.activeThemeId() === null"
          [resolvedColorMode]="theme.resolvedColorMode()"
          (chosen)="choose(null)"
        />

        @if (theme.availableThemes().length > 0) {
          <div class="my-2 border-t qt-border-default"></div>
        }

        @for (entry of theme.availableThemes(); track entry.id) {
          <qt-nav-theme-option
            [theme]="entry"
            [defaultTheme]="theme.defaultTheme()"
            [active]="theme.activeThemeId() === entry.id"
            [resolvedColorMode]="theme.resolvedColorMode()"
            (chosen)="choose(entry.id)"
          />
        } @empty {
          <div class="px-3 py-2 qt-text-xs">Install theme bundles for more options</div>
        }

        <div class="my-2 border-t qt-border-default"></div>

        @for (option of colorModes; track option.mode) {
          <button type="button" (click)="chooseColorMode(option.mode)" [class]="rowClass(theme.colorMode() === option.mode)">
            <span class="w-4 h-4 flex-shrink-0 qt-text-secondary"><qt-icon [name]="option.icon" class="w-4 h-4" /></span>
            <span class="text-sm qt-text-primary flex-1">{{ option.label }}</span>
            @if (theme.colorMode() === option.mode) {
              <qt-icon name="check" class="w-4 h-4 qt-text-brand flex-shrink-0" />
            }
          </button>
        }
      </div>
    }
  `,
})
export class NavThemePanel {
  protected readonly theme = inject(ThemeService);
  private readonly rail = inject(NavRailService);
  protected readonly colorModes = COLOR_MODE_OPTIONS;
  protected readonly rowClass = rowClass;

  constructor() {
    // Declare each theme's heading font so its name is set in its own face.
    injectThemeHeadingFonts(() => [this.theme.defaultTheme()].concat(this.theme.availableThemes()));
  }

  protected async choose(themeId: string | null): Promise<void> {
    await this.theme.setTheme(themeId);
    this.rail.closeFlyout();
  }

  protected chooseColorMode(mode: ColorMode): void {
    void this.theme.setColorMode(mode);
  }
}
