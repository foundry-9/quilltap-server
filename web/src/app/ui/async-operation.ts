import { signal, type Signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';

/** What `asyncOperation` returns. */
export interface AsyncOperation<T> {
  /** True while an operation is running. */
  readonly loading: Signal<boolean>;
  /** The last failure, worded for a person; null when there is none. */
  readonly error: Signal<string | null>;
  /** Runs `operation`; answers its result, or null when it threw. */
  execute: (operation: () => Promise<T>) => Promise<T | null>;
  clearError: () => void;
  setError: (msg: string) => void;
}

/**
 * The loading and error state of an async operation: the port of
 * `useAsyncOperation` (`hooks/useAsyncOperation.ts`).
 *
 * `execute` clears the previous error, shows `loading` while the operation
 * runs, and answers its result. A failure is caught: its message becomes
 * `error` and `execute` answers null, so the caller never needs a try/catch.
 *
 * @example
 * protected readonly save = asyncOperation<UserData>();
 *
 * protected async submit(): Promise<void> {
 *   const result = await this.save.execute(() => fetchUserData(this.userId()));
 *   if (result) this.user.set(result);
 * }
 * // template: <button [disabled]="save.loading()">Save</button>
 * //           @if (save.error(); as message) { <p>{{ message }}</p> }
 */
export function asyncOperation<T>(): AsyncOperation<T> {
  const loading = signal(false);
  const error = signal<string | null>(null);

  const execute = async (operation: () => Promise<T>): Promise<T | null> => {
    try {
      // Clear any previous error when starting a new operation.
      error.set(null);
      loading.set(true);

      const result = await operation();
      loading.set(false);
      return result;
    } catch (err) {
      const errorMessage = getErrorMessage(err, 'Operation failed');

      console.error('Async operation failed:', errorMessage, err);

      error.set(errorMessage);
      loading.set(false);
      return null;
    }
  };

  return {
    loading: loading.asReadonly(),
    error: error.asReadonly(),
    execute,
    clearError: () => error.set(null),
    setError: (msg: string) => error.set(msg),
  };
}
