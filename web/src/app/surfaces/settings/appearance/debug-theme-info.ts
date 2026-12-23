import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import type { ColorMode } from '@/lib/themes/types';

/**
 * The theme's state and four of its variables as swatches, drawn in a
 * development build only: the port of `DebugThemeInfo`
 * (`components/settings/appearance/components/DebugThemeInfo.tsx`).
 */
@Component({
  selector: 'qt-debug-theme-info',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // A block, not `contents`: its parent spaces its children with margins, which a `contents` box cannot take.
  host: { class: 'block' },
  template: `
    <section class="border-t qt-border-default pt-8">
      <details class="text-sm">
        <summary class="cursor-pointer qt-text-secondary hover:qt-text">Debug: Current Theme State</summary>
        <div class="mt-2 p-3 qt-bg-muted rounded-lg font-mono qt-text-xs space-y-2">
          <div>Active Theme ID: {{ activeThemeId() ?? 'default' }}</div>
          <div>Color Mode: {{ colorMode() }}</div>
          <div>Resolved Mode: {{ resolvedColorMode() }}</div>
          <div>Available Themes: {{ themesCount() }}</div>

          <!-- These boxes use the theme's variables directly -->
          <div class="mt-4 pt-4 border-t qt-border-default">
            <div class="qt-text-xs font-semibold mb-2">CSS Variable Test (should change with theme):</div>
            <div class="flex gap-2">
              @for (variable of variables; track variable) {
                <div
                  class="w-12 h-12 rounded border"
                  [style.background-color]="'var(' + variable + ')'"
                  [attr.title]="variable"
                ></div>
              }
            </div>
            <div class="qt-text-xs mt-1">bg / primary / secondary / accent</div>
          </div>
        </div>
      </details>
    </section>
  `,
})
export class DebugThemeInfo {
  readonly activeThemeId = input.required<string | null>();
  readonly colorMode = input.required<ColorMode>();
  readonly resolvedColorMode = input.required<'light' | 'dark'>();
  readonly themesCount = input.required<number>();

  protected readonly variables = ['--theme-background', '--theme-primary', '--theme-secondary', '--theme-accent'];
}
