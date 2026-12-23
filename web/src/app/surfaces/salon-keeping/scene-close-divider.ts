import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { sceneCloseLabel, sceneCloseTime, type SceneCloseView } from '@/lib/ui/salon/scene-closes';

import { Icon } from '../../ui/icon';
import { Modal, ModalFooter } from '../../ui/modal';
import { SceneCloses } from './scene-closes';

/**
 * The divider a close leaves in the transcript. Pressing it opens the close's
 * record, with Remove when it is the latest. The port of `SceneCloseDivider`
 * (`components/chat/scene-close/SceneCloseDivider.tsx`).
 */
@Component({
  selector: 'qt-scene-close-divider',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    @let one = close();
    <!-- The line is the separator, not the row, which holds a button: a separator may hold nothing to press. -->
    <div class="flex items-center gap-2 my-3 px-4">
      <div class="flex-1 border-t qt-border" role="separator" [attr.aria-label]="label()"></div>
      <button type="button" class="qt-button qt-button-ghost qt-text-small inline-flex items-center gap-1" (click)="open.set(true)">
        <qt-icon name="book" class="w-4 h-4" />
        {{ label() }}
      </button>
      <div class="flex-1 border-t qt-border"></div>
    </div>
    @if (open()) {
      <qt-modal
        [title]="one.title || (one.kind === 'dismissed' ? 'A dismissed stretch' : 'A closed scene')"
        [subtitle]="'Closed through a message of ' + when()"
        [busy]="busy()"
        [dirty]="false"
        (closed)="open.set(false)"
      >
        @if (one.kind === 'dismissed') {
          <p class="qt-text-small">Nothing in this stretch was filed anywhere, and the daily sweeps pass over it.</p>
        } @else {
          <div class="space-y-3">
            @if (one.record.length === 0) {
              <p class="qt-text-small">The close filed no items.</p>
            }
            <ul class="space-y-2">
              @for (item of one.record; track $index) {
                <li class="qt-card p-3">
                  <div class="qt-label">{{ item.lead }}{{ item.timePhrase ? ' (' + item.timePhrase + ')' : '' }}</div>
                  <p class="qt-text-small">{{ item.text }}</p>
                  <p class="qt-text-small qt-text-secondary">Witnesses: {{ namesOf(item.witnessCharacterIds) || 'none' }} · {{ scopesOf(item.scopes.length) }}</p>
                  @if (item.worldChange) {
                    <p class="qt-text-small qt-text-secondary">World change: {{ item.worldChange }}</p>
                  }
                </li>
              }
            </ul>
            @if (one.filings.length > 0) {
              <div>
                <div class="qt-label">Filed</div>
                <ul class="qt-text-small">
                  @for (filing of one.filings; track $index) {
                    <li>{{ filing.kind === 'entry' ? (filing.path ?? 'an entry') + ' (' + filing.itemCount + ' ' + (filing.itemCount === 1 ? 'item' : 'items') + ')' : 'standing facts amended' }}</li>
                  }
                </ul>
              </div>
            }
          </div>
        }
        <ng-container qtModalFooter>
          <div class="flex justify-between w-full">
            @if (one.removable) {
              <button type="button" class="qt-button qt-button-secondary hover:qt-text-destructive" [disabled]="busy()" (click)="remove()">Remove</button>
            } @else {
              <span></span>
            }
            <button type="button" class="qt-button qt-button-primary" (click)="open.set(false)">Close</button>
          </div>
        </ng-container>
      </qt-modal>
    }
  `,
})
export class SceneCloseDivider {
  readonly close = input.required<SceneCloseView>();

  private readonly closes = inject(SceneCloses);
  protected readonly open = signal(false);
  protected readonly busy = signal(false);
  protected readonly label = computed(() => sceneCloseLabel(this.close()));
  protected readonly when = computed(() => sceneCloseTime(this.close().throughAt));

  protected namesOf(characterIds: readonly string[]): string {
    return characterIds.map((id) => this.closes.characterNames().get(id) ?? 'someone').join(', ');
  }

  protected scopesOf(count: number): string {
    return count === 0 ? 'witnesses only' : `also filed to ${count} ${count === 1 ? 'history' : 'histories'}`;
  }

  protected async remove(): Promise<void> {
    const gone = await this.closes.remove(this.close(), () => this.busy.set(true));
    this.busy.set(false);
    if (gone) this.open.set(false);
  }
}
