import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { ThemePreviewElements } from './theme-preview-elements';
import { ThemeScope } from './theme-scope';

/**
 * The sample elements dressed in one theme, apart from the rest of the page:
 * the port of `ThemePreviewPanel`
 * (`components/settings/appearance/components/ThemePreviewPanel.tsx`).
 */
@Component({
  selector: 'qt-theme-preview-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ThemePreviewElements, ThemeScope],
  host: { class: 'contents' },
  template: `
    <div class="flex-1 min-w-0">
      @if (label(); as words) {
        <div class="text-center mb-2">
          <span class="qt-text-xs font-medium uppercase tracking-wide">{{ words }}</span>
        </div>
      }

      <div
        class="qt-theme-preview-surface rounded-lg border qt-border-default overflow-hidden"
        [class]="mode()"
        [qtThemeScope]="themeId()"
        [qtThemeScopeChoices]="choices()"
        [qtThemeScopeCss]="compiledCss()"
        style="height: auto; min-height: auto; max-height: none"
      >
        <qt-theme-preview-elements />
      </div>
    </div>
  `,
})
export class ThemePreviewPanel {
  /** The theme's CSS as the server compiled it (already scoped to the theme id); empty for the default. */
  readonly compiledCss = input.required<string>();
  readonly themeId = input.required<string>();
  readonly mode = input.required<'light' | 'dark'>();
  /** The theme's choices (density, …). */
  readonly choices = input<Record<string, string>>({});
  /** Optional label above the preview. */
  readonly label = input<string>();
}
