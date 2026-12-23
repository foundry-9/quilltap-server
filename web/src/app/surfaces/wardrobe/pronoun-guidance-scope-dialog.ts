import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { PronounGuidanceComponentMode } from '@/lib/schemas/wardrobe.types';
import { pronounGuidanceScopeQuestion } from '@/lib/ui/wardrobe/pronoun-guidance-wording';

import { Autofocus } from '../../ui/autofocus';
import { Modal, ModalFooter } from '../../ui/modal';
import type { PronounGuidancePrompt } from './wardrobe-item-actions';

/**
 * "And the pieces?": asked when the row menu changes an outfit's pronoun
 * guidance and at least one of its pieces would change with it. The port of
 * `PronounGuidanceScopeDialog`
 * (`components/wardrobe/PronounGuidanceScopeDialog.tsx`). Three answers: the
 * outfit and its pieces, only the outfit, or (Cancel, Escape, an outside
 * click) nothing at all; a yes/no confirmation could not tell the last two
 * apart.
 */
@Component({
  selector: 'qt-pronoun-guidance-scope-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="A Matter of Tailoring"
      maxWidth="md"
      testId="pronoun-guidance-scope-dialog"
      footerClass="qt-dialog-footer-default flex-wrap"
      (closed)="answered.emit(null)"
    >
      <div class="space-y-2 qt-text-small">
        <p>{{ question() }}</p>
        @if (elsewhere() > 0) {
          <p class="qt-text-secondary">{{ elsewhere() }} of its pieces {{ elsewhere() === 1 ? 'hangs' : 'hang' }} in another wardrobe and will be left precisely as {{ elsewhere() === 1 ? 'it is' : 'they are' }}.</p>
        }
        @if (prompt().hidesItem || prompt().hidesPieces) {
          <p class="qt-text-secondary">Be advised that some of these will retire from the present list, which is keeping to this character's pronouns.</p>
        }
      </div>
      <ng-container qtModalFooter>
        <button type="button" (click)="answered.emit(null)" class="qt-button-ghost">Cancel</button>
        <button type="button" (click)="answered.emit('none')" class="qt-button-secondary">Only the outfit</button>
        <button type="button" (click)="answered.emit('apply')" class="qt-button-primary" qtAutofocus>The outfit and its pieces</button>
      </ng-container>
    </qt-modal>
  `,
})
export class PronounGuidanceScopeDialog {
  readonly prompt = input.required<PronounGuidancePrompt>();
  readonly answered = output<PronounGuidanceComponentMode | null>();

  protected readonly elsewhere = computed(() => this.prompt().elsewhere);
  protected readonly question = computed(() => {
    const { item, change, changing } = this.prompt();
    return pronounGuidanceScopeQuestion(item.title, change, changing);
  });
}
