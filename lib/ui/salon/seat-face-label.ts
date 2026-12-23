/**
 * What a face in the folded participants sidebar is called.
 *
 * @module lib/ui/salon/seat-face-label
 */

/**
 * The button shows the character's initial, where there is no picture of them,
 * and their place in the turn order. Its name begins with what it shows, so
 * that a person who speaks to the page can say what they see (WCAG 2.5.3).
 */
export function seatFaceLabel(face: { name: string; pictured: boolean; position: number | null | undefined; standing: string }): string {
  const shown = [face.pictured ? '' : face.name.charAt(0).toUpperCase(), face.position || ''].filter(Boolean).join(' ')
  return [shown, `${face.name}${face.standing}`, 'expand sidebar'].filter(Boolean).join(', ')
}
