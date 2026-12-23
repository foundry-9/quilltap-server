import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { memorySubject, seenSentence } from '@/lib/ui/salon/message-row';

import { MessageActions } from './message-actions';

/** The in-place editor of a line, which says what the edit disturbs before it is saved. */
@Component({
  selector: 'qt-message-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-chat-message-editor">
      @if (impact()?.status === 'loading') {
        <p class="qt-text-xs qt-text-secondary" role="status">Consulting the ledgers to see who has read this line…</p>
      }
      @if (ready(); as found) {
        @if (found.seenByLlm) {
          <div class="qt-alert-warning" role="alert">{{ seen() }}</div>
        }
        @if (found.memoryCount > 0) {
          <div class="qt-alert-info qt-chat-message-editor-notice">
            <p>
              The Commonplace Book holds {{ found.memoryCount }} {{ found.memoryCount === 1 ? 'memory' : 'memories' }} drawn from
              {{ subject() }}.
            </p>
            @if (found.canRegenerateMemories) {
              <label class="qt-chat-message-editor-option">
                <input
                  #again
                  type="checkbox"
                  [checked]="actions.regenerateMemories()"
                  (change)="actions.regenerateMemories.set(again.checked)"
                />
                <span
                  >Regenerate {{ found.memoryCount === 1 ? 'it' : 'them' }} on save — retire the old and draw fresh ones from the
                  edited text</span
                >
              </label>
            } @else {
              <p class="qt-text-xs">
                No connection profile is at hand to draw fresh ones, so
                {{ found.memoryCount === 1 ? 'it stays' : 'they stay' }} as written.
              </p>
            }
          </div>
        }
      }
      <textarea
        #words
        class="qt-textarea"
        aria-label="Edit message"
        [value]="actions.editContent()"
        [rows]="rows()"
        (input)="actions.editContent.set(words.value)"
      ></textarea>
      <div class="qt-chat-message-editor-actions">
        <button
          type="button"
          class="qt-button qt-button-primary qt-button-sm"
          [disabled]="actions.editContent().trim().length === 0"
          (click)="actions.saveEdit(messageId())"
        >
          Save
        </button>
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="actions.cancelEdit()">Cancel</button>
      </div>
    </div>
  `,
})
export class MessageEditor {
  readonly messageId = input.required<string>();
  protected readonly actions = inject(MessageActions);
  protected readonly impact = computed(() => {
    const impact = this.actions.editImpact();
    return impact?.messageId === this.messageId() ? impact : null;
  });
  protected readonly ready = computed(() => (this.impact()?.status === 'ready' ? (this.impact()?.impact ?? null) : null));
  protected readonly seen = computed(() => seenSentence(this.ready()!));
  protected readonly subject = computed(() => memorySubject(this.ready()!));
  protected readonly rows = computed(() =>
    Math.min(16, Math.max(3, this.actions.editContent().split('\n').length + 1)),
  );
}
