import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { DISGUISE_RUN_IN_PROGRESS_MESSAGE } from '@/lib/ui/disguises/wear';

import { ChangeOfFaceDialog } from '../disguises/change-of-face-dialog';
import { SalonDialogRef } from './salon-dialogs';
import { SalonSession } from './salon-session';

/**
 * "A Change of Face" on a seat of this chat (L16's dialog), opened by name:
 * `SalonDialogs.open('disguise', { participantId })`. Shut while an autonomous
 * room is running.
 */
@Component({
  selector: 'qt-salon-change-of-face',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChangeOfFaceDialog],
  host: { class: 'contents' },
  template: `
    @if (seat(); as target) {
      <qt-change-of-face-dialog
        [chatId]="session.chatId()"
        [projectId]="session.chat()?.projectId ?? null"
        [seat]="target"
        [otherSeats]="others()"
        [blockedReason]="blocked()"
        (closed)="dialog.close()"
      />
    }
  `,
})
export class SalonChangeOfFace {
  protected readonly session = inject(SalonSession);
  protected readonly dialog = inject<SalonDialogRef<{ participantId: string }>>(SalonDialogRef);

  private readonly seated = computed(() =>
    (this.session.chat()?.participants ?? [])
      .filter((p) => p.type === 'CHARACTER' && !p.removedAt && p.status !== 'removed' && p.character)
      .map((p) => ({ participantId: p.id, characterId: p.character!.id, name: p.character!.name })),
  );
  protected readonly seat = computed(() => this.seated().find((s) => s.participantId === this.dialog.payload.participantId) ?? null);
  protected readonly others = computed(() => this.seated().filter((s) => s.participantId !== this.dialog.payload.participantId));
  protected readonly blocked = computed(() => {
    const chat = this.session.chat();
    return chat?.chatType === 'autonomous' && chat.runState === 'running' ? DISGUISE_RUN_IN_PROGRESS_MESSAGE : null;
  });
}
