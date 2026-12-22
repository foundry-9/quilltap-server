import { signal, type WritableSignal } from '@angular/core';

/** What `formState` returns. */
export interface FormState<T> {
  /** The form's values; `set` and `update` replace them. */
  readonly formData: WritableSignal<T>;
  /** Takes an `input` or `change` event from a named field and stores its value. */
  handleChange: (event: Event) => void;
  /** Puts every field back to its initial value. */
  resetForm: () => void;
  /** Sets one field. */
  setField: (name: keyof T, value: T[keyof T]) => void;
}

/**
 * A form's values, with one handler for every field: the port of
 * `useFormState` (`hooks/useFormState.ts`).
 *
 * `handleChange` reads the field's `name`, `type` and value from the event and
 * converts by type:
 * - text and textarea: a string;
 * - checkbox: a boolean;
 * - number and range: a number, if the field's value was a number (an empty
 *   field is 0);
 * - a multiple select: the list of selected values.
 *
 * @example
 * protected readonly form = formState({ name: '', age: 0, acceptTerms: false });
 * // template:
 * // <input name="name" aria-label="Name" [value]="form.formData().name" (input)="form.handleChange($event)" />
 * // <input name="acceptTerms" type="checkbox" aria-label="Accept the terms"
 * //   [checked]="form.formData().acceptTerms" (change)="form.handleChange($event)" />
 * // this.form.setField('age', 25);
 */
export function formState<T extends object>(initialState: T): FormState<T> {
  const formData = signal<T>(initialState);

  const handleChange = (event: Event) => {
    const target = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const { name, type, value } = target;

    formData.update((prevState) => {
      let newValue: unknown = value;

      if (type === 'checkbox') {
        newValue = (target as HTMLInputElement).checked;
      } else if (type === 'number' || type === 'range') {
        // A number only if the field's value was a number.
        const initialValue = prevState[name as keyof T];
        if (typeof initialValue === 'number') {
          newValue = value === '' ? 0 : Number(value);
        }
      } else if (type === 'select-multiple') {
        newValue = Array.from((target as HTMLSelectElement).selectedOptions).map((opt) => opt.value);
      }

      return { ...prevState, [name]: newValue };
    });
  };

  const resetForm = () => formData.set(initialState);

  const setField = (name: keyof T, value: T[keyof T]) => {
    formData.update((prevState) => ({ ...prevState, [name]: value }));
  };

  return { formData, handleChange, resetForm, setField };
}
