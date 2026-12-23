import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject, input, output, signal, viewChild } from '@angular/core';

import { RichEditor } from '../../editor/rich-editor';

/** How long the editor rests before its Markdown is taken: React's bridge waits the same. */
const EDITOR_REST_MS = 16;

/**
 * A Markdown field of the Atlas's dialogs (an entry's knowledge, the wizard's
 * further details): `qt-rich-editor` in the frame React's
 * `MarkdownLexicalEditor` draws. That component's toolbar, "edit source"
 * toggle and typeaheads are lane L8's; when it lands, this field gives way to
 * it.
 *
 * `value` is what the field opens with, read once: the editor owns its text
 * from then on, as React's does. `flush` hands over an edit still resting, so
 * a save made at once goes with every word.
 */
@Component({
  selector: 'qt-atlas-markdown-field',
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
              [disabled]="disabled()"
              [value]="starting()"
              (changed)="edited()"
            />
          </div>
        </div>
      </div>
    </div>
  `,
})
export class AtlasMarkdownField implements OnInit {
  readonly value = input.required<string>();
  readonly ariaLabel = input.required<string>();
  readonly minHeight = input.required<string>();
  readonly disabled = input(false);

  readonly changed = output<string>();

  protected readonly starting = signal('');
  private readonly editor = viewChild.required(RichEditor);
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopTimer());
  }

  ngOnInit(): void {
    this.starting.set(this.value());
  }

  flush(): void {
    if (this.timer !== null) this.take();
  }

  protected edited(): void {
    this.stopTimer();
    this.timer = setTimeout(() => this.take(), EDITOR_REST_MS);
  }

  private take(): void {
    this.stopTimer();
    this.changed.emit(this.editor().getMarkdown());
  }

  private stopTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
