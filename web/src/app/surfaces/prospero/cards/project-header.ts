import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { HeaderDraft, Project } from '@/lib/projects/project-page';

import { Glyph, GlyphFallback } from '../../../ui/glyph';
import { GlyphEditor, type GlyphEditorChange } from '../../../ui/glyph-editor';
import { Icon } from '../../../ui/icon';

/**
 * The head of a project's page: the way back, the glyph, the name and the
 * description, New Chat, and the form that edits them. The port of
 * `ProjectDetailHeader` (`app/prospero/[id]/components/ProjectDetailHeader.tsx`).
 */
@Component({
  selector: 'qt-project-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Glyph, GlyphEditor, GlyphFallback, Icon],
  host: { class: 'contents' },
  template: `
    @let shown = project();
    <div class="flex flex-wrap items-start justify-between gap-4 border-b qt-border-default/60 pb-6">
      <div class="flex items-center gap-4">
        <button type="button" class="qt-text-primary hover:underline text-sm" (click)="closed.emit()">&larr; Projects</button>
        <div
          class="w-12 h-12 rounded-lg flex items-center justify-center text-xl"
          [style.background-color]="shown.color || 'var(--color-muted)'"
        >
          <qt-glyph
            [svg]="editing() ? draft().iconSvg : shown.iconSvg"
            [emoji]="editing() ? draft().icon : shown.icon"
            size="md"
          >
            <qt-icon qtGlyphFallback name="folder" class="w-6 h-6 qt-text-secondary" />
          </qt-glyph>
        </div>
        <div>
          @if (editing()) {
            <input
              #name
              type="text"
              class="qt-heading-2 bg-transparent border-b qt-border-primary focus:outline-none"
              aria-label="Project name"
              [value]="draft().name"
              (input)="edited.emit({ name: name.value })"
            />
            <input
              #description
              type="text"
              class="qt-text-small bg-transparent border-b qt-border-default focus:outline-none w-full"
              aria-label="Project description"
              placeholder="Add a description..."
              [value]="draft().description"
              (input)="edited.emit({ description: description.value })"
            />
          } @else {
            <h1 class="qt-heading-2">{{ shown.name }}</h1>
            @if (shown.description; as words) {
              <p class="qt-text-small">{{ words }}</p>
            }
          }
        </div>
      </div>
      <div class="flex gap-2">
        <a
          [href]="'/salon/new?projectId=' + shown.id"
          class="inline-flex items-center gap-2 rounded-lg qt-bg-success px-4 py-2 text-sm font-semibold qt-text-on-success shadow hover:qt-bg-success/90"
        >
          <qt-icon name="plus" class="w-4 h-4" />
          New Chat
        </a>
        @if (editing()) {
          <button type="button" class="qt-button-secondary" (click)="editCancelled.emit()">Cancel</button>
          <button type="button" class="qt-button qt-button-primary" (click)="saved.emit()">Save</button>
        } @else {
          <button type="button" class="qt-button-secondary" (click)="editAsked.emit()">Edit</button>
        }
      </div>
      @if (editing()) {
        <div class="basis-full max-w-xl">
          <div class="text-sm qt-text mb-2">Icon</div>
          <qt-glyph-editor
            [emoji]="draft().icon"
            [svg]="draft().iconSvg"
            [svgError]="svgError()"
            emojiPlaceholder="e.g., 📜 or 🗺️"
            (changed)="editGlyph($event)"
          />
        </div>
      }
    </div>
  `,
})
export class ProjectHeader {
  readonly project = input.required<Project>();
  readonly editing = input(false);
  readonly draft = input.required<HeaderDraft>();
  /** The server's refusal of the icon's SVG, shown under its box while editing. */
  readonly svgError = input<string | null>(null);

  /** The person asked to go back to the list. */
  readonly closed = output<void>();
  readonly editAsked = output<void>();
  readonly editCancelled = output<void>();
  /** The fields of the draft that changed. */
  readonly edited = output<Partial<HeaderDraft>>();
  readonly saved = output<void>();

  protected editGlyph({ patch }: GlyphEditorChange): void {
    this.edited.emit({
      ...(patch.emoji !== undefined && { icon: patch.emoji }),
      ...(patch.svg !== undefined && { iconSvg: patch.svg }),
    });
  }
}
