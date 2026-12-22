import { Injectable, signal, type Signal } from '@angular/core';

import {
  createToastStore,
  typedToastOptions,
  type ToastEntry,
  type ToastOptions,
  type TypedToastOptions,
} from '@/lib/ui/toast-store';

import type { DataFeedback } from '../data/feedback';

export {
  DEFAULT_TOAST_DURATIONS,
  MAX_VISIBLE_TOASTS,
  toastIdFor,
  type ToastAction,
  type ToastOptions,
  type ToastType,
  type TypedToastOptions,
} from '@/lib/ui/toast-store';

/**
 * The one door for a toast: the port of `lib/toast.tsx` (`showToast`,
 * `show{Success,Info,Warning,Error}Toast`, `dismissToast`). The list and its
 * rules are `lib/ui/toast-store.ts`, shared with React; `qt-toast-region`,
 * mounted once by the app shell, draws it.
 *
 * Success lasts 4 s, information 5 s, a warning 8 s, and an error stays until
 * dismissed; pass a number only when a toast must outlast its kind, and never
 * to shorten an error. Every toast has a close button, and may carry one
 * `action` that points at a recovery that already exists (Retry, Open
 * settings), never "Undo". A toast with the same type and text as one showing
 * restarts that one; at most five show. An error for an action the user can
 * retry in place carries the action's stable id (`toastIdFor`), and the
 * action's next success calls `dismiss(id)` (#651).
 *
 * It is also the data layer's `DataFeedback` (`success` and `error` are that
 * door's two methods): the app provides the door with this service
 * (`{ provide: DataFeedback, useExisting: ToastService }`), so a shared
 * writer's failed or landed save is a toast.
 */
@Injectable({ providedIn: 'root' })
export class ToastService implements DataFeedback {
  private readonly list = signal<readonly ToastEntry[]>([]);
  private readonly store = createToastStore(() => this.list.set(this.store.list()));

  /** The toasts showing, oldest first. */
  readonly toasts: Signal<readonly ToastEntry[]> = this.list.asReadonly();

  /** Shows a toast and returns its id. */
  show(message: string, options: ToastOptions = {}): string {
    return this.store.show(message, options);
  }

  /** A success toast: 4 s unless the caller says otherwise. */
  success(message: string, durationOrOptions?: TypedToastOptions): string {
    return this.store.show(message, typedToastOptions('success', durationOrOptions));
  }

  /** An error toast: stays until dismissed unless the caller names a duration. */
  error(message: string, durationOrOptions?: TypedToastOptions): string {
    return this.store.show(message, typedToastOptions('error', durationOrOptions));
  }

  /** A warning toast: 8 s unless the caller says otherwise. */
  warning(message: string, durationOrOptions?: TypedToastOptions): string {
    return this.store.show(message, typedToastOptions('warning', durationOrOptions));
  }

  /** An information toast: 5 s unless the caller says otherwise. */
  info(message: string, durationOrOptions?: TypedToastOptions): string {
    return this.store.show(message, typedToastOptions('info', durationOrOptions));
  }

  /**
   * Removes a toast now: the id `show` returned, or the stable id a caller
   * gave it. Unknown or already-gone ids are ignored, so an action may clear
   * its error on every success without asking first.
   */
  dismiss(id: string): void {
    this.store.dismiss(id);
  }

  /** The region reports that the pointer is over it or focus is inside it; every timer waits. */
  setHeld(next: { hovered?: boolean; focused?: boolean }): void {
    this.store.setHeld(next);
  }
}
