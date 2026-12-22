import { effect, ElementRef, signal, untracked, type WritableSignal } from '@angular/core';

/** Options for `dialogState`. */
export interface DialogStateOptions<TState> {
  /** Whether the dialog is open (an input signal, usually). */
  isOpen: () => boolean;
  /**
   * The state to reset to when the dialog closes. A function is read at each
   * reset (and once at the start), for an initial state made from an input.
   */
  initialState: TState | (() => TState);
  /** Further reset work (clearing a file input, say). */
  onReset?: () => void;
}

/** What `dialogState` returns. */
export interface DialogState<TState> {
  /** The dialog's state; `set` and `update` replace it. */
  readonly state: WritableSignal<TState>;
  /** Reset the state to its initial value. */
  reset: () => void;
  /** Update a single field of the state. */
  setField: <K extends keyof TState>(field: K, value: TState[K]) => void;
  /** Update several fields at once. */
  setFields: (fields: Partial<TState>) => void;
  /** Clear the `error` field, if the state has one. */
  clearError: () => void;
}

/**
 * A dialog's state, reset whenever the dialog is closed: the port of
 * `useDialogState` (`hooks/useDialogState.ts`).
 *
 * It gathers what every dialog with a little state of its own repeated: the
 * state goes back to its initial value when the dialog closes, and `onReset`
 * does whatever else a reset needs (clearing a file input). Call it in an
 * injection context.
 *
 * @example
 * readonly open = input(false);
 * protected readonly dialog = dialogState({
 *   isOpen: this.open,
 *   initialState: { step: 'file', error: null as string | null, importing: false },
 * });
 * // this.dialog.setField('step', 'preview');
 * // template: @if (dialog.state().error; as message) { <p>{{ message }}</p> }
 */
export function dialogState<TState>(options: DialogStateOptions<TState>): DialogState<TState> {
  const { isOpen, initialState, onReset } = options;
  const initial = (): TState =>
    typeof initialState === 'function' ? (initialState as () => TState)() : initialState;

  const state = signal<TState>(untracked(initial));

  const reset = () => {
    state.set(untracked(initial));
    onReset?.();
  };

  // Reset the state when the dialog closes (and at the start, when it starts
  // closed). Only `isOpen` is followed: the reset itself must not re-run this.
  effect(() => {
    if (!isOpen()) untracked(reset);
  });

  const setField = <K extends keyof TState>(field: K, value: TState[K]) => {
    state.update((prev) => ({ ...prev, [field]: value }) as TState);
  };

  const setFields = (fields: Partial<TState>) => {
    state.update((prev) => ({ ...prev, ...fields }) as TState);
  };

  const clearError = () => {
    state.update((prev) => {
      if (prev && typeof prev === 'object' && 'error' in prev) {
        return { ...prev, error: null } as TState;
      }
      return prev;
    });
  };

  return { state, reset, setField, setFields, clearError };
}

/** Options for `dialogStateWithFileInput`. */
export interface DialogStateWithFileInputOptions<TState> extends DialogStateOptions<TState> {
  /** The dialog's file input (a `viewChild` signal, usually); cleared on every reset. */
  fileInput: () => ElementRef<HTMLInputElement> | HTMLInputElement | null | undefined;
}

/**
 * `dialogState` for an import dialog: every reset also clears the file input,
 * so the same file can be chosen again. The port of
 * `useDialogStateWithFileInput`; the input comes from the caller's `viewChild`
 * where React handed back a ref.
 *
 * @example
 * private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('file');
 * protected readonly dialog = dialogStateWithFileInput({
 *   isOpen: this.open,
 *   initialState: { step: 'file', selectedFile: null as File | null },
 *   fileInput: this.fileInput,
 * });
 * // template: <input #file type="file" aria-label="Choose a file" />
 */
export function dialogStateWithFileInput<TState>(
  options: DialogStateWithFileInputOptions<TState>,
): DialogState<TState> {
  const { fileInput, onReset } = options;
  return dialogState({
    ...options,
    onReset: () => {
      const found = untracked(fileInput);
      const element = found instanceof ElementRef ? found.nativeElement : found;
      if (element) element.value = '';
      onReset?.();
    },
  });
}
