import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { SettingsPersona } from '@/lib/settings/registry';

import { injectSubsystemInfo } from '../../theme/subsystem-info';

/**
 * The persona badge a settings card wears: the responsible member of staff's
 * thumbnail, named in `alt` and described in the tooltip. It reads the
 * theme-resolved subsystem, so a theme that renames or re-images a persona
 * changes every badge. The port of `PersonaBadge`
 * (`components/settings/PersonaBadge.tsx`).
 */
@Component({
  selector: 'qt-persona-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <span class="qt-settings-persona-badge" [attr.title]="tooltip()" [attr.data-persona]="persona()">
      @if (info().thumbnail; as thumbnail) {
        <img [src]="thumbnail" [alt]="info().name" />
      } @else {
        <span role="img" [attr.aria-label]="info().name">{{ initial() }}</span>
      }
    </span>
  `,
})
export class PersonaBadge {
  readonly persona = input.required<SettingsPersona>();

  protected readonly info = injectSubsystemInfo(() => this.persona());
  protected readonly tooltip = computed(() => `${this.info().name} — ${this.info().description}`);
  protected readonly initial = computed(() => this.info().name.replace(/^The /, '').charAt(0));
}
