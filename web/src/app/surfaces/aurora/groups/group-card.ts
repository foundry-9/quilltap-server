import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { Group } from '@/lib/groups/group-page';

import { Glyph, GlyphFallback } from '../../../ui/glyph';
import { Icon } from '../../../ui/icon';

/**
 * One group on the shelf: its glyph on its colour, its name, how many belong
 * to it, Edit and Delete. The port of `GroupCard`
 * (`app/aurora/components/GroupCard.tsx`). A press anywhere on the card but
 * its buttons opens the group too.
 */
@Component({
  selector: 'qt-group-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Glyph, GlyphFallback, Icon],
  host: { class: 'contents' },
  template: `
    <!-- A pointer's shortcut to what the card's own Edit button does from the keyboard, as in React. -->
    <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
    <div class="qt-entity-card cursor-pointer hover:qt-border-primary/50 transition-colors" (click)="onCardClick($event)">
      <div class="flex items-start justify-between mb-4">
        <div class="flex items-center gap-3">
          <div
            class="w-10 h-10 rounded-lg flex items-center justify-center text-lg"
            [style.background-color]="group().color || 'var(--color-muted)'"
          >
            <qt-glyph [svg]="group().iconSvg" [emoji]="group().icon" size="sm">
              <qt-icon qtGlyphFallback name="users" class="w-5 h-5 qt-text-secondary" />
            </qt-glyph>
          </div>
          <div>
            <h2 class="text-xl font-semibold qt-text">{{ group().name }}</h2>
            <p class="qt-text-small">{{ group().memberCount ?? 0 }} member{{ group().memberCount !== 1 ? 's' : '' }}</p>
          </div>
        </div>
      </div>

      @if (group().description; as words) {
        <p class="line-clamp-2 qt-text-small mb-4">{{ words }}</p>
      }

      <div class="qt-entity-card-actions flex gap-2">
        <button type="button" class="qt-button qt-button-primary flex-1" title="Edit group" (click)="opened.emit()">
          Edit
        </button>
        <button
          type="button"
          class="qt-button-secondary qt-shadow-sm hover:qt-text-destructive"
          title="Delete group"
          [attr.aria-label]="'Delete ' + group().name"
          (click)="deleteAsked.emit()"
        >
          <qt-icon name="trash" class="w-5 h-5" />
        </button>
      </div>
    </div>
  `,
})
export class GroupCard {
  readonly group = input.required<Group>();
  readonly opened = output<void>();
  readonly deleteAsked = output<void>();

  protected onCardClick(event: MouseEvent): void {
    // The card's own buttons answer for themselves.
    if ((event.target as HTMLElement).closest('button, a')) return;
    this.opened.emit();
  }
}
