/**
 * Loaded before every spec file (`web/vitest.config.ts`).
 *
 * jsdom draws nothing, and its stand-in for the browser's frame loop
 * sometimes never starts when many spec files run at once: every
 * `requestAnimationFrame` in that file then waits for ever, and each spec of a
 * dialog (which takes focus a frame after it opens) times out. A frame here is
 * a plain timer instead, which also puts it under `vi.useFakeTimers()` with
 * the other timers.
 */
const FRAME_MS = 16;

globalThis.requestAnimationFrame = (callback: FrameRequestCallback): number =>
  setTimeout(() => callback(performance.now()), FRAME_MS) as unknown as number;

globalThis.cancelAnimationFrame = (handle: number): void => {
  clearTimeout(handle);
};
