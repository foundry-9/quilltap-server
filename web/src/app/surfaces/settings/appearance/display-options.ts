import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { ColorMode } from '@/lib/themes/types';

import { Icon } from '../../../ui/icon';
import { SettingsCard } from '../../../ui/settings-card';
import { ColorModeSelector } from './color-mode-selector';

/**
 * The colour mode, under any error from loading the preference: the port of
 * `DisplayOptions` (`components/settings/appearance/DisplayOptions.tsx`).
 */
@Component({
  selector: 'qt-display-options',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ColorModeSelector, Icon, SettingsCard],
  // A block, not `contents`: its parent spaces its children with margins, which a `contents` box cannot take.
  host: { class: 'block' },
  template: `
    @if (error(); as message) {
      <div class="qt-alert-error mb-4 flex items-center gap-2">
        <qt-icon name="alert-circle" class="w-5 h-5 flex-shrink-0" />
        <span>{{ message }}</span>
      </div>
    }

    <qt-settings-card
      title="Color Mode"
      subtitle="Choose how Quilltap should appear. You can select light mode, dark mode, or follow your system settings."
    >
      <qt-color-mode-selector
        [value]="colorMode()"
        [resolvedMode]="resolvedColorMode()"
        (chosen)="colorModeChosen.emit($event)"
      />
    </qt-settings-card>
  `,
})
export class DisplayOptions {
  readonly colorMode = input.required<ColorMode>();
  readonly resolvedColorMode = input.required<'light' | 'dark'>();
  readonly error = input<string | null>(null);

  readonly colorModeChosen = output<ColorMode>();
}
