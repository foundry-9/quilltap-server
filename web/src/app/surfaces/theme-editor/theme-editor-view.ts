import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import type { EditorMode } from '@/lib/themes/editor-model';
import type { ThemeEditorTabPayload } from '@/lib/workspace/types';

import { ThemeService } from '../../theme/theme.service';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { DraftEditor } from './draft-editor';
import { DraftList } from './draft-list';
import { injectThemeDraft } from './drafts-data';

/** One draft, read and then edited. The port of `OpenDraft` (`app/calliope/ThemeEditorView.tsx`). */
@Component({
  selector: 'qt-open-draft',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DraftEditor],
  host: { class: 'block' },
  template: `
    @if (draft.isLoading()) {
      <p class="p-4 qt-text-small qt-text-muted">Unrolling the draft…</p>
    } @else if (!draft.error() && draft.data()) {
      <qt-draft-editor [detail]="draft.data()!" [mode]="mode()" (modeChanged)="modeChanged.emit($event)" (back)="back.emit()" />
    } @else {
      <div class="max-w-4xl mx-auto p-4 space-y-3">
        <p role="alert" class="qt-text-small qt-text-destructive">{{ failure() }}</p>
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="back.emit()">All drafts</button>
      </div>
    }
  `,
})
export class OpenDraft {
  readonly draftId = input.required<string>();
  readonly mode = input.required<EditorMode>();
  readonly modeChanged = output<EditorMode>();
  readonly back = output<void>();

  protected readonly draft = injectThemeDraft(() => this.draftId());
  protected readonly failure = computed(() => apiErrorMessage(this.draft.error(), 'That draft could not be found.'));
}

/**
 * Calliope's Atelier: the theme-editor workspace tab. The port of
 * `app/calliope/ThemeEditorView.tsx`.
 *
 * The list of drafts, or one draft open for editing. The panel wears the
 * house default theme (`data-theme="default"`) and its own light or dark
 * class, so the editor stays legible while the rest of Quilltap previews the
 * draft. Re-opening the tab with a draft id in its payload opens that draft.
 */
@Component({
  selector: 'qt-theme-editor-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DraftList, OpenDraft],
  host: { class: 'contents' },
  template: `
    <div
      data-theme="default"
      class="h-full overflow-y-auto qt-scroll-container qt-bg-default qt-text"
      [class.light]="mode() === 'light'"
      [class.dark]="mode() === 'dark'"
      data-testid="theme-editor-panel"
      data-editor-scroll=""
      data-inspect-ignore=""
      data-inspect-editor=""
    >
      <!-- One pass for each draft, so another draft starts its editor afresh. -->
      @for (id of open(); track id) {
        <qt-open-draft [draftId]="id" [mode]="mode()" (modeChanged)="editMode.set($event)" (back)="selected.set(null)" />
      } @empty {
        <qt-draft-list (opened)="selected.set($event)" />
      }
    </div>
  `,
})
export class ThemeEditorView {
  private readonly theme = inject(ThemeService);
  private readonly tab = inject(WorkspaceTabRef, { optional: true });

  /** The draft the tab was opened, or opened again, on. */
  private readonly requested = computed(() => (this.tab?.tab().payload as ThemeEditorTabPayload | undefined)?.draftId ?? null);
  protected readonly selected = linkedSignal<string | null, string | null>({
    source: this.requested,
    computation: (requested, previous) => requested ?? previous?.value ?? null,
  });
  protected readonly open = computed(() => {
    const id = this.selected();
    return id === null ? [] : [id];
  });

  protected readonly editMode = signal<EditorMode | null>(null);
  protected readonly mode = computed<EditorMode>(() => {
    const window: EditorMode = this.theme.resolvedColorMode() === 'dark' ? 'dark' : 'light';
    return this.selected() === null ? window : (this.editMode() ?? window);
  });
}
