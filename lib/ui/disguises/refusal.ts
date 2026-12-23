/**
 * The Disguises' words for a refusal the server answered with a code, and for
 * the question a delete asks. Shared by the React and the Angular Disguises.
 * Client-safe: pure.
 *
 * @module lib/ui/disguises/refusal
 */

import { DisguiseRequestError } from '@/lib/disguises/request'
import { describeItemRefusal } from '@/lib/folder-browser/item-tier'

/** The words for a refusal the server answered with a code. */
export function describeDisguiseRefusal(error: unknown, fallback: string): string {
  return describeItemRefusal(error, fallback, {
    RequestError: DisguiseRequestError,
    nameTaken: (name) => `A disguise called "${name}" already hangs on this shelf. Choose another name for the newcomer.`,
  })
}

/** The delete confirmation, with the letters that would go with it. */
export function deleteDisguiseMessage(name: string, waiting: number | null): string {
  const base = `Burn "${name}" for good? Its portraits go with it, and the face can never be worn again.`
  if (waiting === null) return `${base} Any letters waiting for it would be destroyed unread.`
  if (waiting === 0) return `${base} No letters are waiting for it.`
  return `${base} ${waiting === 1 ? 'One letter is' : `${waiting} letters are`} waiting for it, and will be destroyed unread.`
}
