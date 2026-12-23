import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { MarkdownField } from './markdown-field';
import { QuillAnimation } from './quill-animation';

/**
 * The second half of "say it in the character's own voice": the heading, the
 * wait, and the proposal, which can be edited. The port of
 * `VoiceRewriteReviewPanel` (`components/chat/VoiceRewriteReviewPanel.tsx`),
 * for an announcement by an off-scene character and for a line spoken as a
 * seat. When it shows, and what becomes of the text, is the dialog's business.
 */
@Component({
  selector: 'qt-voice-rewrite-review-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownField, QuillAnimation],
  host: { class: 'block' },
  template: `
    <span class="qt-label mb-2">What {{ characterName() }} will say</span>
    @if (generating()) {
      <div class="qt-border-primary border rounded p-6 flex flex-col items-center justify-center gap-3 min-h-32">
        <qt-quill-animation size="lg" />
        <div class="qt-text-secondary text-sm">Generating in character…</div>
      </div>
    } @else {
      <qt-markdown-field [value]="value()" [disabled]="disabled()" [ariaLabel]="ariaLabel()" (changed)="changed.emit($event)" />
    }
  `,
})
export class VoiceRewriteReviewPanel {
  readonly characterName = input.required<string>();
  /** The rewrite is under way: the quill stands in for the editor. */
  readonly generating = input(false);
  readonly value = input.required<string>();
  readonly disabled = input(false);
  readonly ariaLabel = input.required<string>();
  readonly changed = output<string>();
}
