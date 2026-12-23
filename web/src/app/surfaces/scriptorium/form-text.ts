/**
 * Reads a submitted form's text fields by name; a field that is not drawn
 * reads as empty. The store dialogs leave the name and the patterns to the
 * browser until they are sent, as React's do.
 */
export function formText(event: Event): (name: string) => string {
  const data = new FormData(event.target as HTMLFormElement);
  return (name) => {
    const value = data.get(name);
    return typeof value === 'string' ? value : '';
  };
}
