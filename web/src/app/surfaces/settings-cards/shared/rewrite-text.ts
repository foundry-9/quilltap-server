/**
 * Put a key's rewritten text into a "Try it" box with the caret where the
 * rewrite left it, and answer the text, for the signal the box is bound to.
 * The box already holds it when Angular next renders, so the caret stays
 * (React's `useTryItTextarea` puts it back after the render instead).
 */
export function rewriteText(box: HTMLTextAreaElement, text: string, caret: number): string {
  box.value = text;
  box.setSelectionRange(caret, caret);
  return text;
}
