import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Injectable, Injector, inject, signal, type Type } from '@angular/core';

import { NotPortedNotice } from '../../workspace/doors';
import { SALON_DIALOG_NAMES, SALON_LOADERS, type SalonDialogId } from './salon-places';

/** The dialog a component is, as it sees itself: what it was opened with, and how it closes. */
export class SalonDialogRef<Payload = unknown> {
  constructor(
    readonly payload: Payload,
    readonly close: () => void,
  ) {}
}

interface OpenDialog {
  id: SalonDialogId;
  component: Type<unknown>;
  injector: Injector;
}

/**
 * The dialogs other lanes own, opened by name from anywhere in the Salon: the
 * port of what `useModalState` and `ChatModals` do for them. One that is not
 * ported yet says so.
 */
@Injectable()
export class SalonDialogs {
  private readonly injector = inject(Injector);
  private readonly notice = inject(NotPortedNotice);
  private readonly loaders = inject(SALON_LOADERS).dialogs;
  readonly open$ = signal<readonly OpenDialog[]>([]);

  isPorted(id: SalonDialogId): boolean {
    return id in this.loaders;
  }

  async open(id: SalonDialogId, payload?: unknown): Promise<void> {
    const load = this.loaders[id];
    if (!load) {
      this.notice.say(SALON_DIALOG_NAMES[id]);
      return;
    }
    // Asked for again while it is open, it keeps what has been typed in it.
    if (payload === undefined && this.open$().some((dialog) => dialog.id === id)) return;
    const component = await load();
    const ref = new SalonDialogRef(payload, () => this.close(id));
    const injector = Injector.create({ parent: this.injector, providers: [{ provide: SalonDialogRef, useValue: ref }] });
    this.open$.update((all) => [...all.filter((dialog) => dialog.id !== id), { id, component, injector }]);
  }

  close(id: SalonDialogId): void {
    this.open$.update((all) => all.filter((dialog) => dialog.id !== id));
  }
}

/** Draws the open dialogs. Mounted once by the Salon's view. */
@Component({
  selector: 'qt-salon-dialogs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgComponentOutlet],
  host: { class: 'contents' },
  template: `
    @for (dialog of dialogs.open$(); track dialog.id) {
      <ng-container *ngComponentOutlet="dialog.component; injector: dialog.injector" />
    }
  `,
})
export class SalonDialogsOutlet {
  protected readonly dialogs = inject(SalonDialogs);
}
