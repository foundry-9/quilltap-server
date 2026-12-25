import {
  DOCUMENT,
  DestroyRef,
  type EnvironmentProviders,
  inject,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
} from '@angular/core';

/** The whole message, in the wording browsers use now and the one they used before. */
const NOTICE = /^ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)\.?$/;

/**
 * Whether an uncaught `error` event is only the browser saying that a
 * `ResizeObserver` callback changed a size, and that it will tell of that change
 * in the next frame. Nothing was thrown, so the event carries no error; one that
 * does is a real error, whatever its message.
 */
export function isResizeObserverLoopNotice(event: Pick<ErrorEvent, 'error' | 'message'>): boolean {
  return (event.error === null || event.error === undefined) && NOTICE.test(event.message);
}

/**
 * Keeps that one notice out of the console. The transcript raises it by design:
 * a row that changes size moves the others inside the observer's callback
 * (`surfaces/salon/transcript-virtualizer.ts`), because a move put off to the
 * next frame would show the rows over one another. Every other error goes on to
 * `provideBrowserGlobalErrorListeners()`; do not add another message here.
 */
export function provideResizeObserverNoticeFilter(): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideEnvironmentInitializer(() => {
      const window = inject(DOCUMENT).defaultView;
      if (!window) return;
      const onError = (event: ErrorEvent) => {
        if (!isResizeObserverLoopNotice(event)) return;
        // Neither Angular's listener nor the browser itself is to log it.
        event.stopImmediatePropagation();
        event.preventDefault();
      };
      window.addEventListener('error', onError, { capture: true });
      inject(DestroyRef).onDestroy(() => window.removeEventListener('error', onError, { capture: true }));
    }),
  ]);
}
