/**
 * The modes of the "Move to… / Copy to… / Hard link to…" destination picker
 * and the words each is offered in — shared by the React and the Angular
 * picker. Client-safe: pure.
 *
 * @module lib/folder-browser/destination
 */

/** `save` writes something new (a Console output) into the chosen folder. */
export type DestinationMode = 'move' | 'copy' | 'link' | 'save'

export const DESTINATION_VERBS: Record<DestinationMode, { verb: string; working: string; title: string }> = {
  move: { verb: 'Move', working: 'Moving…', title: 'Move' },
  copy: { verb: 'Copy', working: 'Copying…', title: 'Copy' },
  link: { verb: 'Link', working: 'Linking…', title: 'Hard link' },
  save: { verb: 'Save', working: 'Saving…', title: 'Save' },
}
