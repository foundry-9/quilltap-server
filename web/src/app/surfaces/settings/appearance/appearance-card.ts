import { ChangeDetectionStrategy, Component, inject, isDevMode } from '@angular/core';

import type { ColorMode } from '@/lib/themes/types';

import { ThemeService } from '../../../theme/theme.service';
import { LoadingState } from '../../../ui/loading-state';
import { DebugThemeInfo } from './debug-theme-info';
import { DisplayOptions } from './display-options';
import { ThemeBrowser } from './theme-browser';
import { ThemeSelector } from './theme-selector';

/**
 * The Appearance card: colour mode, the theme worn, and the theme registries.
 * The port of `AppearanceTab` (`components/settings/appearance/index.tsx`) and
 * `useAppearanceSettings`, over the app's one `ThemeService`.
 */
@Component({
  selector: 'qt-appearance-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DebugThemeInfo, DisplayOptions, LoadingState, ThemeBrowser, ThemeSelector],
  host: { class: 'contents' },
  template: `
    @if (theme.isLoading()) {
      <qt-loading-state message="Loading appearance settings..." />
    } @else {
      <div class="space-y-8">
        <qt-display-options
          [colorMode]="theme.colorMode()"
          [resolvedColorMode]="theme.resolvedColorMode()"
          [error]="theme.error()"
          (colorModeChosen)="setColorMode($event)"
        />

        <!-- Full width, with a card per theme -->
        <qt-theme-selector />

        <!-- Browse and install from registries -->
        <qt-theme-browser />

        @if (development) {
          <qt-debug-theme-info
            [activeThemeId]="theme.activeThemeId()"
            [colorMode]="theme.colorMode()"
            [resolvedColorMode]="theme.resolvedColorMode()"
            [themesCount]="theme.availableThemes().length"
          />
        }
      </div>
    }
  `,
})
export class AppearanceCard {
  protected readonly theme = inject(ThemeService);
  protected readonly development = isDevMode();

  protected setColorMode(mode: ColorMode): void {
    void this.theme.setColorMode(mode);
  }
}
