import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { ColorMode } from '@/lib/themes/types';

import { Icon } from '../../../ui/icon';

interface ColorModeOption {
  value: ColorMode;
  label: string;
  icon: 'sun' | 'moon' | 'monitor';
}

const COLOR_MODE_OPTIONS: readonly ColorModeOption[] = [
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
  { value: 'system', label: 'System', icon: 'monitor' },
];

/**
 * Light, dark or the system's, as a compact row of buttons: the port of
 * `ColorModeSelector`
 * (`components/settings/appearance/components/ColorModeSelector.tsx`). System
 * says which of the two it comes to now.
 */
@Component({
  selector: 'qt-color-mode-selector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <div class="flex flex-wrap gap-2">
      @for (option of options; track option.value) {
        <button
          type="button"
          class="flex-1 flex items-center justify-center gap-2 px-3 py-2 qt-label border rounded-lg transition-colors"
          [class]="stateClasses(option)"
          [disabled]="disabled()"
          [attr.aria-pressed]="value() === option.value"
          (click)="chosen.emit(option.value)"
        >
          <qt-icon [name]="option.icon" class="w-4 h-4" />
          <span>{{ option.value === 'system' ? 'System (' + resolvedMode() + ')' : option.label }}</span>
        </button>
      }
    </div>
  `,
})
export class ColorModeSelector {
  readonly value = input.required<ColorMode>();
  readonly resolvedMode = input.required<'light' | 'dark'>();
  readonly disabled = input(false);

  readonly chosen = output<ColorMode>();

  protected readonly options = COLOR_MODE_OPTIONS;

  protected stateClasses(option: ColorModeOption): string {
    const selected =
      this.value() === option.value
        ? 'qt-border-primary qt-bg-primary qt-text-on-primary'
        : 'qt-border-default qt-bg-card qt-hover-accent qt-text';
    return `${selected} ${this.disabled() ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`;
  }
}
