import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { StateEditor } from './state-editor';

/** This chat's state, opened by name: `SalonDialogs.open('state-editor')`. */
@Component({
  selector: 'qt-salon-state-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StateEditor],
  host: { class: 'contents' },
  template: `<qt-state-editor entityType="chat" [entityId]="session.chatId()" [entityName]="session.chat()?.title" (closed)="dialog.close()" />`,
})
export class SalonStateEditor {
  protected readonly session = inject(SalonSession);
  protected readonly dialog = inject(SalonDialogRef);
}
