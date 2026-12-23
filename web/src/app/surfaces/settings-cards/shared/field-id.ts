let next = 0;

/** An id no other field on the page has, to start a card's field ids with (React's `useId`). */
export function fieldId(): string {
  return `qt-settings-field-${++next}`;
}
