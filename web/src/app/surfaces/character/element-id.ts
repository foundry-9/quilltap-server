let next = 0;

/** A document-unique id for a label and its control: React's `useId`. */
export function elementId(name: string): string {
  return `qt-character-${name}-${++next}`;
}
