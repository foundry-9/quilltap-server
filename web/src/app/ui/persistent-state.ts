import { DestroyRef, effect, inject, signal, type WritableSignal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type { PersistentStateCodec } from '@/lib/ui/persistent-state';

export { booleanCodec, type PersistentStateCodec } from '@/lib/ui/persistent-state';

/**
 * A signal mirrored to one `localStorage` key and kept in step with other
 * browser tabs: the port of `usePersistentState` (`hooks/usePersistentState.ts`),
 * and the only file in the app that touches `localStorage` (a gate holds it).
 *
 * - It starts from the stored value when there is one the codec accepts,
 *   else from `initial`.
 * - Every value is written back under `key`.
 * - A `storage` event for `key` from another tab replaces the value.
 *
 * `codec.parse` turns the stored text into a value, or `undefined` to ignore
 * it (malformed, or the wrong shape) and keep what is there. For per-viewer
 * conveniences only: a private window or blocked storage just keeps `initial`.
 *
 * Call it in an injection context, once per key in a page: two signals for one
 * key in one page do not hear each other.
 */
export function persistentState<T>(key: string, initial: T, codec: PersistentStateCodec<T>): WritableSignal<T> {
  const { parse, serialize } = codec;
  const value = signal<T>(initial);

  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw === null ? undefined : parse(raw);
    if (parsed !== undefined) value.set(parsed);
  } catch (error) {
    console.warn('Unable to load stored preference', { key, error: getErrorMessage(error) });
  }

  effect(() => {
    const next = value();
    try {
      window.localStorage.setItem(key, serialize(next));
    } catch (error) {
      console.warn('Unable to persist stored preference', { key, error: getErrorMessage(error) });
    }
  });

  const onStorage = (event: StorageEvent) => {
    if (event.key !== key || event.newValue === null) return;
    let parsed: T | undefined;
    try {
      parsed = parse(event.newValue);
    } catch {
      return;
    }
    if (parsed !== undefined) value.set(parsed);
  };
  window.addEventListener('storage', onStorage);
  inject(DestroyRef).onDestroy(() => window.removeEventListener('storage', onStorage));

  return value;
}
