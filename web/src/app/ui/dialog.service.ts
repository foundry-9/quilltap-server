import {
  ApplicationRef,
  EnvironmentInjector,
  Injectable,
  Injector,
  createComponent,
  inject,
  type ComponentRef,
  type Type,
} from '@angular/core';

import type { ConfirmOptions } from '@/lib/ui/confirm';
import { imperativeDialogContainer } from '@/lib/ui/dialog-routing';

import { AlertDialog } from './alert-dialog';
import { DIALOG_TARGET, windowContainer } from './dialog-layer';
import { PromptDialog } from './prompt-dialog';

export type { ConfirmFn, ConfirmOptions, ConfirmTone } from '@/lib/ui/confirm';

/** Marks the element an imperatively summoned dialog is mounted on (`alert` or `prompt`). */
export const IMPERATIVE_DIALOG_ATTR = 'data-qt-imperative-dialog';

/**
 * The one door for a confirmation, a prompt and an alert: the port of
 * `showConfirmation`, `showPrompt` and `showAlert` (`lib/alert.tsx`). Never
 * `window.confirm`, and never a dialog of a surface's own for these.
 *
 * Each call mounts one dialog and resolves with what it closes with. The
 * dialogs are `qt-modal`s: the shell draws the backdrop and places it. Inside
 * the workspace that is the dialog host of the pane that asked (the `origin`,
 * else the focused element's pane, else the focused pane; #645); elsewhere the
 * window. A pane's host can go while the dialog is up (the split closes): the
 * dialog then closes with its Cancel answer, so no caller is left waiting.
 *
 * Every destructive ask goes through `confirm` with `tone: 'danger'` and a
 * `confirmLabel` that names what happens ("Delete chat"), or through
 * `qt-destructive-actions` or `qt-delete-confirm-popover`.
 */
@Injectable({ providedIn: 'root' })
export class DialogService {
  private readonly appRef = inject(ApplicationRef);
  private readonly environment = inject(EnvironmentInjector);
  private readonly injector = inject(Injector);

  /**
   * Shows an alert with the given message. Resolves with the label of the
   * pressed button, or nothing when it is dismissed. With no buttons it draws
   * Close, and a Copy button for the message.
   */
  alert(message: string, buttons?: readonly string[]): Promise<string | undefined> {
    return this.mount<AlertDialog, string | undefined>('alert', AlertDialog, undefined, undefined, (ref, close) => {
      ref.setInput('message', message);
      ref.setInput('buttons', buttons);
      ref.setInput('showCopy', !buttons || buttons.length === 0);
      ref.instance.closed.subscribe(close);
    });
  }

  /**
   * Shows a confirmation. Resolves true only when the confirm button is
   * pressed; Escape, the backdrop and Cancel resolve false.
   *
   * The string form draws Cancel and Confirm, for non-destructive asks. The
   * options form names the confirm button, and with `tone: 'danger'` draws it
   * red with Cancel focused.
   */
  confirm(message: string): Promise<boolean>;
  confirm(options: ConfirmOptions): Promise<boolean>;
  confirm(messageOrOptions: string | ConfirmOptions): Promise<boolean> {
    if (typeof messageOrOptions === 'string') {
      return this.alert(messageOrOptions, ['Cancel', 'Confirm']).then((result) => result === 'Confirm');
    }
    const { body, confirmLabel, cancelLabel = 'Cancel', tone = 'default', origin } = messageOrOptions;
    return this.mount<AlertDialog, boolean>('alert', AlertDialog, false, origin, (ref, close) => {
      ref.setInput('message', body);
      ref.setInput('confirmLabel', confirmLabel);
      ref.setInput('cancelLabel', cancelLabel);
      ref.setInput('tone', tone);
      ref.setInput('showCopy', false);
      ref.instance.closed.subscribe((label) => close(label === confirmLabel));
    });
  }

  /**
   * Shows a prompt with a text field. Resolves with the entered text when
   * confirmed, or nothing when cancelled (Escape, the backdrop, Cancel).
   */
  prompt(message: string, defaultValue?: string): Promise<string | undefined> {
    return this.mount<PromptDialog, string | undefined>('prompt', PromptDialog, undefined, undefined, (ref, close) => {
      ref.setInput('message', message);
      if (defaultValue !== undefined) ref.setInput('defaultValue', defaultValue);
      ref.instance.closed.subscribe(close);
    });
  }

  /** Mount one dialog on an element of its own on the window, and resolve with what it closes with. */
  private mount<C, T>(
    kind: 'alert' | 'prompt',
    component: Type<C>,
    dismissed: T,
    origin: Element | null | undefined,
    bind: (ref: ComponentRef<C>, close: (value: T) => void) => void,
  ): Promise<T> {
    return new Promise((resolve) => {
      // Read before anything mounts: the dialog takes focus once it is drawn.
      const target = { container: imperativeDialogContainer(origin) };
      const hostElement = document.createElement('div');
      hostElement.setAttribute(IMPERATIVE_DIALOG_ATTR, kind);
      windowContainer()?.appendChild(hostElement);

      const ref = createComponent(component, {
        environmentInjector: this.environment,
        hostElement,
        elementInjector: Injector.create({
          providers: [{ provide: DIALOG_TARGET, useValue: target }],
          parent: this.injector,
        }),
      });

      let closed = false;
      let watcher: MutationObserver | null = null;
      const close = (value: T) => {
        if (closed) return;
        closed = true;
        watcher?.disconnect();
        this.appRef.detachView(ref.hostView);
        ref.destroy();
        hostElement.remove();
        resolve(value);
      };

      const paneHost = target.container;
      if (paneHost && typeof MutationObserver !== 'undefined') {
        watcher = new MutationObserver(() => {
          if (!paneHost.isConnected) close(dismissed);
        });
        const root = windowContainer();
        if (root) watcher.observe(root, { childList: true, subtree: true });
      }

      bind(ref, close);
      this.appRef.attachView(ref.hostView);
      ref.changeDetectorRef.detectChanges();
    });
  }
}
