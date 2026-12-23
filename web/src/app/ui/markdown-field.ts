import { ChangeDetectionStrategy, Component, computed, effect, input, output, untracked, viewChild } from '@angular/core';

import { RichEditor } from '../editor/rich-editor';

/**
 * The Markdown field of a form: the port of `MarkdownLexicalEditor`
 * (`components/markdown-editor/MarkdownLexicalEditor.tsx`), a framed
 * `qt-rich-editor` whose value is Markdown in and Markdown out.
 *
 * The editor owns the live text and `changed` answers each edit with the
 * whole document as Markdown, so a form binds `[value]="draft()"` and writes
 * back what it is given: a value that is only the editor's own text coming
 * round again does not reset the caret, and any other (a load, another file)
 * replaces the document. React needs a `remountKey` for that; this does not.
 *
 * The formatting toolbar and its *Edit markdown source* toggle belong above
 * the text and are not here: they are the toolbar's lane's (L8).
 *
 * @example
 * <qt-markdown-field ariaLabel="Dressing instructions" minHeight="8rem" [value]="draft()" (changed)="draft.set($event)" />
 */
@Component({
  selector: 'qt-markdown-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RichEditor],
  host: {
    class:
      'block rounded-lg border qt-border-default qt-bg-card qt-shadow-sm overflow-clip focus-within:outline-none focus-within:ring-2 focus-within:ring-ring',
    role: 'group',
    '[attr.aria-label]': 'ariaLabel()',
  },
  template: `
    <div class="qt-doc-editor-with-gutter">
      <div class="flex-1">
        <div class="relative">
          <qt-rich-editor
            #editor
            [value]="opening()"
            [disabled]="disabled()"
            [ariaLabel]="ariaLabel()"
            lineHeight="1.6"
            [minHeight]="minHeight()"
            (changed)="report()"
          />
        </div>
      </div>
    </div>
  `,
})
export class MarkdownField {
  readonly value = input.required<string>();
  readonly disabled = input(false);
  readonly ariaLabel = input('Markdown editor');
  /** Minimum height of the text area; any CSS height. */
  readonly minHeight = input('12rem');

  /** The document as Markdown, after each edit. */
  readonly changed = output<string>();

  private readonly editor = viewChild.required<RichEditor>('editor');
  /** What the field was made with: the editor's document until `value` brings another. */
  protected readonly opening = computed(() => untracked(this.value));
  /** The text the editor holds, as this field last gave it or heard it. */
  private held: string | null = null;

  constructor() {
    effect(() => {
      const value = this.value();
      const editor = this.editor();
      this.held ??= this.opening();
      if (value === this.held) return;
      this.held = value;
      untracked(() => editor.setMarkdown(value));
    });
  }

  protected report(): void {
    const markdown = this.editor().getMarkdown();
    this.held = markdown;
    this.changed.emit(markdown);
  }
}
