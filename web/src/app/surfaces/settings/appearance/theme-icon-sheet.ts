import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { Icon, type IconName } from '../../../ui/icon';
import { ThemeScope } from './theme-scope';

/**
 * A theme's icon overrides, each in four states, inside an element that wears
 * the theme, so the CSS the preview panel put on the page resolves them to the
 * theme's own shapes and colours. The port of `ThemeIconSheet`
 * (`components/settings/appearance/components/ThemePreviewModal.tsx`).
 */
@Component({
  selector: 'qt-theme-icon-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ThemeScope],
  host: { class: 'contents' },
  template: `
    <!-- Legend for the four state columns -->
    <div class="flex items-center gap-3 mb-3 qt-text-xs qt-text-secondary">
      <span class="font-medium">States:</span>
      <span>default</span>
      <span aria-hidden="true">·</span>
      <span>muted</span>
      <span aria-hidden="true">·</span>
      <span>hover</span>
      <span aria-hidden="true">·</span>
      <span>on-primary</span>
    </div>

    <div
      class="qt-theme-preview-surface border qt-border-default rounded-lg p-4"
      [class]="mode()"
      [qtThemeScope]="themeId()"
      [qtThemeScopeChoices]="choices()"
      style="height: auto; min-height: auto; max-height: none"
    >
      <div class="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-4">
        @for (icon of icons(); track icon.name) {
          <div class="flex flex-col items-center gap-2 p-2 rounded-lg border qt-border-default">
            <div class="flex items-center gap-2">
              <!-- default -->
              <span class="qt-text-primary inline-flex"><qt-icon [name]="iconName(icon.name)" class="w-6 h-6" /></span>
              <!-- muted, disabled -->
              <span class="qt-text-secondary opacity-50 inline-flex"><qt-icon [name]="iconName(icon.name)" class="w-6 h-6" /></span>
              <!-- hover, active -->
              <span class="qt-text-primary qt-bg-muted rounded p-1 inline-flex"><qt-icon [name]="iconName(icon.name)" class="w-6 h-6" /></span>
              <!-- on-primary: the icon takes the primary button's foreground -->
              <span class="qt-button-primary rounded p-1 inline-flex"><qt-icon [name]="iconName(icon.name)" class="w-6 h-6" /></span>
            </div>
            <span class="font-mono qt-text-xs select-all break-all text-center">{{ icon.name }}</span>
          </div>
        }
      </div>
    </div>
  `,
})
export class ThemeIconSheet {
  readonly icons = input.required<readonly { name: string; src: string }[]>();
  readonly themeId = input.required<string>();
  readonly mode = input.required<'light' | 'dark'>();
  readonly choices = input.required<Record<string, string>>();

  /** An override's name was checked against the app's icon names when the theme was read. */
  protected iconName(name: string): IconName {
    return name as IconName;
  }
}
