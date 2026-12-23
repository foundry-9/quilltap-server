import {
  ApplicationRef,
  EnvironmentInjector,
  Injector,
  createComponent,
  inject,
  signal,
  type Signal,
  type Type,
} from '@angular/core';

import { windowContainer } from '../../ui/dialog-layer';
import { ToastService } from '../../ui/toast.service';

/**
 * The open / close state behind a window-level item dialog (the Wardrobe's,
 * the Inventory's, the Atlas's, Disguises'), which any surface summons with
 * `inject(InventoryDialog).open({ characterId, chatId })`. The port of
 * `ItemDialogProvider` (`components/providers/item-dialog-provider.tsx`).
 *
 * A kind extends it with a root service and says how its dialog is loaded.
 * React mounts each dialog in its layout; here the service mounts it on the
 * window the first time it is opened, so the shell needs no line for it and
 * the dialog's code is fetched only when it is wanted. The dialog is a
 * `qt-modal`, which places itself over the pane it was asked from; its
 * component reads this service with `injectItemDialog()`.
 *
 * @example
 * @Injectable({ providedIn: 'root' })
 * export class InventoryDialog extends ItemDialog<InventoryDialogContext> {
 *   protected readonly load = () => import('./inventory-control-dialog').then((m) => m.InventoryControlDialog);
 * }
 */
export abstract class ItemDialog<C> {
  private readonly appRef = inject(ApplicationRef);
  private readonly environment = inject(EnvironmentInjector);
  private readonly toasts = inject(ToastService);
  private readonly opened = signal(false);
  private readonly given = signal<C | null>(null);
  private mounting: Promise<void> | null = null;

  /** Loads the component that draws the dialog while {@link isOpen}. */
  protected abstract readonly load: () => Promise<Type<unknown>>;

  readonly isOpen: Signal<boolean> = this.opened.asReadonly();
  readonly context: Signal<C | null> = this.given.asReadonly();

  open(context?: C): void {
    this.given.set(context ?? null);
    this.opened.set(true);
    this.mounting ??= this.mount();
  }

  close(): void {
    this.opened.set(false);
  }

  private async mount(): Promise<void> {
    try {
      const component = await this.load();
      const ref = createComponent(component, {
        environmentInjector: this.environment,
        // The dialog reads its service as `ItemDialog`, so its file need not
        // import the service's, which loads it.
        elementInjector: Injector.create({
          providers: [{ provide: ItemDialog, useValue: this }],
          parent: this.environment,
        }),
      });
      windowContainer()?.appendChild(ref.location.nativeElement as HTMLElement);
      this.appRef.attachView(ref.hostView);
    } catch (error) {
      console.error('[ItemDialog] The dialog failed to load', { error });
      this.mounting = null;
      this.close();
      this.toasts.error('This dialog could not be fetched from the server.');
    }
  }
}

/** The service a window-level dialog is drawn for. Called by the component the service loads. */
export function injectItemDialog<C>(): ItemDialog<C> {
  return inject<ItemDialog<C>>(ItemDialog);
}
