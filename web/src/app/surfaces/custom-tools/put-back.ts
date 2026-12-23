/** Shows `text` in a field whose typed text was made over (a name kept to its grammar), with the caret where it was. */
export function putBack(field: HTMLInputElement, text: string): void {
  if (field.value === text) return;
  const caret = (field.selectionStart ?? field.value.length) - (field.value.length - text.length);
  field.value = text;
  const at = Math.max(0, Math.min(caret, text.length));
  field.setSelectionRange(at, at);
}
