/**
 * How a shared writer in `data/` tells the person what happened.
 *
 * React's writers call `showSuccessToast` / `showErrorToast` themselves. Here
 * the writers ask this door instead, so the data layer names no component:
 * the toast service (phase A4, spec 2 §5.6) provides it. There is no default
 * provider on purpose. A writer used where nothing provides the door fails at
 * injection, so a failed save can never pass unannounced.
 */
export abstract class DataFeedback {
  /** A write landed and has something to say. */
  abstract success(message: string): void;
  /** A write failed; `message` is already worded for a person. */
  abstract error(message: string): void;
}
