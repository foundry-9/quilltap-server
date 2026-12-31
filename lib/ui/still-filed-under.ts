/**
 * What a delete says of the document stores whose files carry the deleted thing still
 * (`owedBy` of `DELETE /api/v1/tags/[id]` and `/api/v1/projects/[id]`).
 */

import type { StillFiledUnder } from '@/lib/api/contract/responses';

/** How many stores a sentence names before it counts the rest. */
const NAMED = 3;

/** Why each kind carries it still, and when it is tidied: one store, and several. */
const FATE: Record<StillFiledUnder['reason'], { why: string; one: string; several: string }> = {
  frozen: { why: 'being frozen', one: 'the moment it thaws', several: 'as each thaws' },
  converting: { why: 'being in the hands of the converters', one: 'when Quilltap next starts', several: 'when Quilltap next starts' },
  unwritable: { why: 'having declined the pen', one: 'when Quilltap next starts', several: 'when Quilltap next starts' },
};

function namesOf(stores: readonly StillFiledUnder[]): string {
  const names = stores.slice(0, NAMED).map(({ name }) => `"${name}"`);
  if (stores.length > NAMED) return `${names.join(', ')} and ${stores.length - NAMED} more`;
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** `done` when no store carries it, else one sentence for each reason, with the stores' names. */
export function deletedText(done: string, what: 'tag' | 'project', owedBy: readonly StillFiledUnder[]): string {
  if (owedBy.length === 0) return done;
  const sentences = (Object.keys(FATE) as Array<StillFiledUnder['reason']>).flatMap((reason) => {
    const stores = owedBy.filter((store) => store.reason === reason);
    if (stores.length === 0) return [];
    const { why, one, several } = FATE[reason];
    return `${namesOf(stores)} still ${stores.length === 1 ? 'carries' : 'carry'} it, ${why}, and will be tidied ${stores.length === 1 ? one : several}.`;
  });
  return [`The ${what} is gone from the books.`, ...sentences].join(' ');
}
