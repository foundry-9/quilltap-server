import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, untracked, viewChild } from '@angular/core';

import { RichEditor } from '../../../editor/rich-editor';

/** How long the editor rests before its Markdown is read: React's bridge waits the same. */
const EDITOR_REST_MS = 16;

/**
 * The Markdown editor of a form field, in the frame React's
 * `MarkdownLexicalEditor` draws. Its toolbar, its *Edit markdown source*
 * toggle and its typeaheads are lane L8's (`components/markdown-editor`), and
 * so is the tint of `{{char}}` and `{{user}}`; when that field lands, this one
 * gives way to it.
 *
 * The editor owns the live text and `changed` answers an edit with the whole
 * document. A `value` that is the editor's own text coming round is left
 * alone; any other replaces the document, unless `hold` is true, and then as
 * soon as it is not. A new `epoch` makes it take `value` whatever holds it.
 *
 * @example
 * <qt-prose-editor ariaLabel="Scenario content" minHeight="10rem" [value]="content()" (changed)="content.set($event)" />
 */
@Component({
  selector: 'qt-prose-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RichEditor],
  host: { class: 'block' },
  template: `
    <div
      class="rounded-lg border qt-border-default qt-bg-card qt-shadow-sm overflow-clip focus-within:outline-none focus-within:ring-2 focus-within:ring-ring"
      role="group"
      [attr.aria-label]="ariaLabel()"
    >
      <div class="qt-doc-editor-with-gutter">
        <div class="flex-1">
          <div class="relative">
            <qt-rich-editor
              lineHeight="1.6"
              [ariaLabel]="ariaLabel()"
              [minHeight]="minHeight()"
              [placeholder]="placeholder()"
              placeholderClass="pointer-events-none absolute inset-0 select-none overflow-hidden qt-text-secondary opacity-70 px-6 py-4 leading-[1.6]"
              [disabled]="disabled()"
              [value]="opening()"
              (changed)="edited()"
            />
          </div>
        </div>
      </div>
    </div>
  `,
})
export class ProseEditor {
  readonly value = input.required<string>();
  readonly ariaLabel = input.required<string>();
  readonly minHeight = input('12rem');
  readonly placeholder = input('');
  readonly disabled = input(false);
  /** Keep the editor's own text whatever `value` says. */
  readonly hold = input(false);
  /** A change makes the editor take `value`, held or not. */
  readonly epoch = input(0);

  /** The document as Markdown, once an edit has come to rest. */
  readonly changed = output<string>();

  private readonly editor = viewChild.required(RichEditor);
  /** What the editor was made with. */
  protected readonly opening = computed(() => untracked(this.value));
  /** The text the editor holds, as this field last gave it or heard it. */
  private held: { text: string; epoch: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    effect(() => {
      const text = this.value();
      const epoch = this.epoch();
      const hold = this.hold();
      this.held ??= { text: this.opening(), epoch };
      const afresh = epoch !== this.held.epoch;
      if (!afresh && (hold || text === this.held.text)) return;
      this.held = { text, epoch };
      untracked(() => {
        this.stopTimer();
        this.editor().setMarkdown(text);
      });
    });
    inject(DestroyRef).onDestroy(() => this.stopTimer());
  }

  /** Hand over an edit still at rest, so what follows (a save) goes with every word. */
  flush(): void {
    if (this.timer !== null) this.take();
  }

  protected edited(): void {
    this.stopTimer();
    this.timer = setTimeout(() => this.take(), EDITOR_REST_MS);
  }

  private take(): void {
    this.stopTimer();
    const text = this.editor().getMarkdown();
    this.held = { text, epoch: this.held?.epoch ?? this.epoch() };
    this.changed.emit(text);
  }

  private stopTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
