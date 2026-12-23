/**
 * "What about the components?" — the choices offered when an outfit is moved
 * or copied, and their words. Pure; shared by both UIs.
 *
 * @module lib/ui/wardrobe/component-mode
 */

/** What travels with a composite outfit: its components, or nothing. */
export type ComponentMode = 'move' | 'copy' | 'none'

/** The starting choice for a move or a copy. */
export function defaultComponentMode(mode: 'move' | 'copy'): ComponentMode {
  return mode === 'move' ? 'move' : 'copy'
}

/** The choices for a move (move / copy / leave) or a copy (copy / leave). */
export function componentModeOptions(mode: 'move' | 'copy'): ReadonlyArray<{ value: ComponentMode; label: string }> {
  return mode === 'move'
    ? [
        { value: 'move', label: 'Move the components along with it' },
        { value: 'copy', label: 'Copy the components (originals stay behind)' },
        { value: 'none', label: 'Leave the components behind' },
      ]
    : [
        { value: 'copy', label: 'Copy the components along with it' },
        { value: 'none', label: 'Copy the outfit alone' },
      ]
}

/** The footnote, by where the components go: another wardrobe, or a folder. */
export const COMPONENT_MODE_NOTE: Record<'wardrobe' | 'folder', string> = {
  wardrobe:
    'All or nothing — the choice covers every component, nested pieces included. Only components living in the same wardrobe travel; pieces from a shared tier stay put. The transferred outfit is rewired to point at whichever components arrive with it.',
  folder:
    'All or nothing — the choice covers every component, nested pieces included. Only components filed in this wardrobe travel; pieces borrowed from a shared tier stay put. Copied components take a "(copy)" title, and the outfit is rewired to point at them.',
}
