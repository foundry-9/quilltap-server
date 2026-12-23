import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { ProjectSummary } from '@/lib/projects/project-page';

import { Glyph, GlyphFallback } from '../../ui/glyph';
import { Icon } from '../../ui/icon';

/**
 * One project on the list: its glyph on its colour, its name and counts, Open
 * and Delete. The port of `ProjectCard`
 * (`app/prospero/components/ProjectCard.tsx`). A press anywhere on the card
 * but its buttons opens the project too.
 */
@Component({
  selector: 'qt-project-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Glyph, GlyphFallback, Icon],
  host: { class: 'contents' },
  template: `
    @let shown = project();
    <!-- A pointer's shortcut to what the card's own Open button does from the keyboard, as in React. -->
    <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
    <div class="qt-entity-card cursor-pointer hover:qt-border-primary/50 transition-colors" (click)="onCardClick($event)">
      <div class="flex items-start justify-between mb-4">
        <div class="flex items-center gap-3">
          <div
            class="w-10 h-10 rounded-lg flex items-center justify-center text-lg"
            [style.background-color]="shown.color || 'var(--color-muted)'"
          >
            <qt-glyph [svg]="shown.iconSvg" [emoji]="shown.icon" size="sm">
              <qt-icon qtGlyphFallback name="folder" class="w-5 h-5 qt-text-secondary" />
            </qt-glyph>
          </div>
          <div>
            <h2 class="text-xl font-semibold qt-text">{{ shown.name }}</h2>
            <p class="qt-text-small">
              {{ shown.chatCount }} chat{{ shown.chatCount !== 1 ? 's' : '' }} &bull; {{ shown.fileCount }} file{{
                shown.fileCount !== 1 ? 's' : ''
              }}
            </p>
          </div>
        </div>
      </div>

      @if (shown.description; as words) {
        <p class="line-clamp-2 qt-text-small mb-4">{{ words }}</p>
      }

      <div class="qt-entity-card-actions flex gap-2">
        <button type="button" class="qt-button qt-button-primary flex-1" (click)="opened.emit()">Open</button>
        <button
          type="button"
          class="qt-button-secondary qt-shadow-sm hover:qt-text-destructive"
          title="Delete project"
          aria-label="Delete project"
          (click)="deleteAsked.emit()"
        >
          <qt-icon name="trash" class="w-5 h-5" />
        </button>
      </div>
    </div>
  `,
})
export class ProjectCard {
  readonly project = input.required<ProjectSummary>();
  readonly opened = output<void>();
  readonly deleteAsked = output<void>();

  protected onCardClick(event: MouseEvent): void {
    // The card's own buttons answer for themselves.
    if ((event.target as HTMLElement).closest('button, a')) return;
    this.opened.emit();
  }
}
