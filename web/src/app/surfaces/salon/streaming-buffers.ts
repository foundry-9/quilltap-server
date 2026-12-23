import { DestroyRef, inject, signal, type Signal } from '@angular/core';

/** Text that arrives faster than the screen is drawn: the latest is shown once per frame. */
export interface FrameBuffer {
  readonly text: Signal<string>;
  schedule(text: string): void;
  reset(): void;
}

/** A {@link FrameBuffer} (the port of `useStreamingBuffers`, one per text). Called in an injection context. */
export function frameBuffer(): FrameBuffer {
  const text = signal('');
  let latest = '';
  let frame: number | null = null;
  const cancel = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };
  inject(DestroyRef).onDestroy(cancel);
  return {
    text: text.asReadonly(),
    schedule(next) {
      latest = next;
      frame ??= requestAnimationFrame(() => {
        frame = null;
        text.set(latest);
      });
    },
    reset() {
      cancel();
      latest = '';
      text.set('');
    },
  };
}
