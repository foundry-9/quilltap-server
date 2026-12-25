/** Small DOM helpers the Atelier's templates share. */

let minted = 0;

/** An element id of its own for a label or a description to point at. */
export function mintId(what: string): string {
  return `qt-atelier-${what}-${minted++}`;
}

/** What a field holds after an event on it. */
export function valueOf(event: Event): string {
  return (event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
}

/** Whether a checkbox is ticked after an event on it. */
export function checkedOf(event: Event): boolean {
  return (event.target as HTMLInputElement).checked;
}

/** Whether the `<details>` an event came from is open. */
export function openOf(event: Event): boolean {
  return (event.target as HTMLDetailsElement).open;
}
