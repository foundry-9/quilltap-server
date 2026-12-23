import { untracked, type Signal } from '@angular/core';

import { draftOf } from '../../../data/draft';

/** A profile editor's draft: the form's copy of the profile it opened with. */
export interface ProfileDraft<T extends object> {
  readonly value: Signal<T>;
  /** The draft differs from what the editor opened with (#516). */
  readonly dirty: Signal<boolean>;
  update: (change: (previous: T) => T) => void;
  setField: <K extends keyof T>(name: K, value: T[K]) => void;
}

/** What a profile editor's own fields are given to write one of the draft's fields with. */
export type SetField<T extends object> = ProfileDraft<T>['setField'];

/**
 * A draft of what `opening` makes, once: the port of `useProfileDraft`
 * (`components/profiles/use-profile-draft.ts`). The editor is mounted per
 * opening, and its opening value already carries anything chosen for the
 * person on the way in (a provider from a card, the only key a provider has),
 * so those are not changes; a list that is read again later changes nothing.
 *
 * `opening` runs the first time the draft is read, so it may read the
 * editor's required inputs.
 */
export function profileDraft<T extends object>(opening: () => T): ProfileDraft<T> {
  let opened: T | undefined;
  const draft = draftOf<T>(() => (opened ??= untracked(opening)));
  return {
    value: draft.value,
    dirty: draft.dirty,
    update: draft.update,
    setField: (name, value) => draft.update((previous) => ({ ...previous, [name]: value })),
  };
}
