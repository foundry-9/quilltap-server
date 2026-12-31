/** A store that is left alone is never swapped (refactor 5.1, S11.P8). */

import { mayBeSwapped } from '../store-overwrites';

const build = (handled: number) => ({ here: { id: 'shelf' }, handled });

it.each([
  ['everything the file holds of it was written', build(3), 3, undefined, true],
  ['the file holds nothing of it', build(0), 0, new Set<string>(), true],
  ['another store was left alone', build(3), 3, new Set(['cellar']), true],
  ['it was left alone', build(3), 3, new Set(['shelf']), false],
  ['nothing of the file reached it', build(0), 3, new Set<string>(), false],
  ['a part of the file did not reach it', build(2), 3, undefined, false],
])('when %s', (_when, built, promised, leftAlone, may) => {
  expect(mayBeSwapped(built, promised, leftAlone)).toBe(may);
});
