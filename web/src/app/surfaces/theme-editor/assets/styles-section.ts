import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal, viewChild } from '@angular/core';

import type { DraftDetail } from '@/lib/themes/drafts/types';
import { themeDraftAction } from '@/lib/ui/theme-editor/drafts-client';
import { stylesheetHasErrors, stylesheetIssues, stylesheetMarkers } from '@/lib/ui/theme-editor/styles-model';

import { CodeEditor } from '../../../editor/code/code-editor';
import { checkedOf, mintId } from '../dom';
import { DraftOperations } from '../draft-saver';
import { ConfirmRemoveDialog } from './shared';
import { StylesReference } from './styles-reference';

/** Where the stylesheet's save stands, as the draft editor sees it. */
export type StylesStatus = 'saved' | 'unsaved' | 'saving' | 'conflict';

const STATUS_TEXT: Record<StylesStatus, string> = {
  saved: 'Saved',
  unsaved: 'Waiting to be saved',
  saving: 'Saving…',
  conflict: 'Changed elsewhere — the newer version is before you',
};

/** Quiet before the editor hands its text up; the draft editor's queue adds its own pause. */
const EMIT_DELAY_MS = 300;

/** What the stylesheet may say, stated once. The port of `Rules`. */
@Component({
  selector: 'qt-styles-rules',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <ul class="qt-text-xs qt-text-secondary list-disc pl-5 space-y-0.5">
      <li>Every rule is fitted to this theme alone, automatically; nothing you write reaches another.</li>
      <li>Keyframe names are made unique, so an animation never collides with the house’s own.</li>
      <li><code>&#64;import</code> and <code>&#64;font-face</code> are not admitted; fonts go in the Fonts section.</li>
      <li>A <code>url()</code> must name one of this draft’s images.</li>
    </ul>
  `,
})
export class StylesRules {}

/**
 * The Custom CSS section. The port of
 * `components/theme-editor/assets/StylesSection.tsx`.
 *
 * The draft's stylesheet in the shared code editor, the rules stated once,
 * the engine's errors and warnings on their lines, and the reference panel
 * beside it. The section holds no save logic of its own: the editor's text
 * goes up through `changed` to the draft editor, which saves it with the
 * tokens' queue and revision handling and previews the scoped CSS the save
 * returns. `flush` is how the draft editor gets a pending edit out of the
 * code editor before any other operation; the code editor also hands up what
 * is pending when it goes, so closing the section loses nothing.
 */
@Component({
  selector: 'qt-atelier-styles',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CodeEditor, ConfirmRemoveDialog, StylesReference, StylesRules],
  host: { class: 'block' },
  template: `
    @if (detail().styles; as styles) {
      <div class="px-4 pb-4 space-y-3">
        <qt-styles-rules />
        <!-- Side by side only when the section itself is wide enough: the Atelier often sits in a narrow pane. -->
        <div class="@container">
          <div class="grid gap-3 @3xl:grid-cols-[minmax(0,1fr)_18rem] items-start">
            <div class="space-y-2 min-w-0">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <h4 [id]="headingId" class="qt-text-small font-medium"><span class="font-mono">{{ styles.path }}</span></h4>
                <span class="qt-text-xs qt-text-muted" aria-live="polite">{{ STATUS_TEXT[status()] }}</span>
              </div>
              <qt-code-editor
                language="css"
                minHeight="16rem"
                maxHeight="70vh"
                [value]="value()"
                [markers]="markers()"
                [ariaLabelledBy]="headingId"
                [debounceMs]="EMIT_DELAY_MS"
                (changed)="changed.emit($event)"
              />
              @if (hasErrors()) {
                <p class="qt-alert-warning qt-text-small" role="status">The preview goes on wearing the last stylesheet that compiled until {{ errorCount() === 1 ? 'this is' : 'these are' }} mended.</p>
              }
              @if (issues().length > 0) {
                <ul class="space-y-1" aria-label="Problems in the stylesheet">
                  @for (issue of issues(); track $index) {
                    <li class="qt-text-xs" [class.qt-text-destructive]="issue.severity === 'error'" [class.qt-text-warning]="issue.severity !== 'error'">
                      @if (issue.line !== undefined) {
                        <button type="button" class="qt-inline-link mr-1" (click)="reveal(issue.line)">Line {{ issue.line }}</button>
                      }
                      {{ issue.severity === 'error' ? 'Error: ' : 'Warning: ' }}{{ issue.message }}
                    </li>
                  }
                </ul>
              }
              <button type="button" class="qt-button qt-button-ghost qt-button-sm" [disabled]="operations.busy()" (click)="removing.set(true)">Remove the stylesheet</button>
            </div>
            <qt-styles-reference [images]="detail().images" (inserted)="insert($event)" />
          </div>
        </div>
      </div>

      <qt-confirm-remove-dialog [open]="removing()" title="Remove the stylesheet?" confirmLabel="Remove stylesheet" [remove]="remove" (closed)="removing.set(false)">
        <p>The theme stops wearing its custom CSS; the tokens are untouched.</p>
        <label [attr.for]="deleteId" class="flex items-center gap-2">
          <input [id]="deleteId" type="checkbox" [checked]="deleteFile()" (change)="deleteFile.set(checkedOf($event))" />
          <span>Throw away <span class="font-mono">{{ styles.path }}</span> as well</span>
        </label>
        @if (!deleteFile()) {
          <p class="qt-text-secondary">The file stays in the draft, where a later stylesheet can take it up again.</p>
        }
      </qt-confirm-remove-dialog>
    } @else {
      <div class="px-4 pb-4 space-y-3">
        <p class="qt-text-small">Tokens dress most of a theme. What they cannot say — a textured panel, a heading with its letters spaced just so, a lamp that flickers — is written as CSS of your own, and this is where it lives.</p>
        <qt-styles-rules />
        <button type="button" class="qt-button qt-button-primary qt-button-sm" [disabled]="operations.busy()" (click)="begin()">Begin a stylesheet</button>
      </div>
    }
  `,
})
export class StylesSection {
  readonly detail = input.required<DraftDetail>();
  /** The stylesheet as edited (the draft editor's copy). */
  readonly value = input.required<string>();
  readonly status = input.required<StylesStatus>();
  readonly changed = output<string>();

  protected readonly operations = inject(DraftOperations);
  private readonly editor = viewChild(CodeEditor);
  protected readonly STATUS_TEXT = STATUS_TEXT;
  protected readonly EMIT_DELAY_MS = EMIT_DELAY_MS;
  protected readonly headingId = mintId('stylesheet');
  protected readonly deleteId = mintId('delete-stylesheet');
  protected readonly checkedOf = checkedOf;
  protected readonly removing = signal(false);
  protected readonly deleteFile = signal(true);

  protected readonly issues = computed(() => {
    const { issues, styles } = this.detail();
    return styles ? stylesheetIssues(issues, styles.path) : [];
  });
  protected readonly markers = computed(() => {
    const { issues, styles } = this.detail();
    return styles ? stylesheetMarkers(issues, styles.path) : [];
  });
  protected readonly hasErrors = computed(() => {
    const { issues, styles } = this.detail();
    return styles ? stylesheetHasErrors(issues, styles.path) : false;
  });
  protected readonly errorCount = computed(() => this.issues().filter((issue) => issue.severity === 'error').length);

  /** Hand up what the code editor is still holding. */
  flush(): void {
    this.editor()?.flush();
  }

  /** Insert text at the cursor (the inspector's "Write CSS for this"); false while there is no stylesheet to write in. */
  insert(text: string): boolean {
    const editor = this.editor();
    if (!editor?.editorView()) return false;
    editor.insertAtCursor(text);
    return true;
  }

  protected reveal(line: number): void {
    this.editor()?.revealLine(line);
  }

  protected begin(): void {
    void this.operations.run((manifestRevision, id) =>
      themeDraftAction<{ draft: DraftDetail; path: string; created: boolean }>(id, 'set-styles-file', { manifestRevision }),
    );
  }

  protected readonly remove = async (): Promise<boolean> => {
    const deleteFile = this.deleteFile();
    const result = await this.operations.run((manifestRevision, id) =>
      themeDraftAction<{ draft: DraftDetail; deleted: string[] }>(id, 'clear-styles-file', { manifestRevision, deleteFile }),
    );
    return result.ok;
  };
}
