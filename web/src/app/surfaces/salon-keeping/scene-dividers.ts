import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { Message } from '@/lib/ui/salon/types';

import { SceneCloseDivider } from './scene-close-divider';
import { SceneCloses } from './scene-closes';

/** The dividers of the scenes closed at a line (the Salon's `scene-dividers` slot). */
@Component({
  selector: 'qt-scene-dividers',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SceneCloseDivider],
  host: { class: 'contents' },
  template: `
    @for (close of shown(); track close.id) {
      <qt-scene-close-divider [close]="close" />
    }
  `,
})
export class SceneDividers {
  readonly message = input.required<Message>();
  readonly place = input.required<'before' | 'after'>();

  private readonly closes = inject(SceneCloses);
  protected readonly shown = computed(() => this.closes.dividers(this.message(), this.place()));
}
