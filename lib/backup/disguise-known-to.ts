/**
 * Remap a disguise-ledger row's `knownTo` — who is in on a wearing.
 *
 * The value is either the string `"everyone"` (the whole room, later
 * arrivals included), which names no row and is kept as it is, or an array
 * of chat participant ids, each of which follows its seat. A seat the
 * resolver does not know is dropped from the array (`onMissing: 'null'` in
 * the id-field table): a confidant who is not in the chat lets no one in.
 *
 * The one rule for both sides: restore (`restore/uuid-remap.ts`) and `.qtap`
 * import (`import/quilltap-import/import-disguise-timeline.ts`) call it with
 * their own resolver. `ID_FIELDS` lists the field as bespoke on both.
 *
 * @module backup/disguise-known-to
 */

import type { DisguiseKnownTo } from '@/lib/schemas/chat-disguise-timeline.types';

export interface KnownToRemapResult {
  knownTo: DisguiseKnownTo;
  /** Seats dropped because the resolver did not know them. */
  dropped: number;
}

/** Remap `knownTo` through `resolveSeat` (the seat's id in the destination, or undefined). Pure. */
export function remapDisguiseKnownTo(
  knownTo: DisguiseKnownTo,
  resolveSeat: (participantId: string) => string | undefined,
): KnownToRemapResult {
  if (knownTo === 'everyone') return { knownTo, dropped: 0 };
  const out: string[] = [];
  let dropped = 0;
  for (const id of knownTo) {
    const mapped = resolveSeat(id);
    if (mapped === undefined) {
      dropped += 1;
      continue;
    }
    if (!out.includes(mapped)) out.push(mapped);
  }
  return { knownTo: out, dropped };
}
