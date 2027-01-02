/**
 * The tag ids a row carries, under the ids the tags have here.
 *
 * Two tags of a file can be one tag here (one by its id, the other by its
 * name), and a row that had both must then have it once. So everything that
 * translates a row's tag ids does it here: the id-field table, and the
 * memories, files and link meta of an import or a restore.
 *
 * @module tags/ids
 */

/** `ids` through `idOf`, each once, in the place of its first. */
export function mapTagIds(ids: readonly string[], idOf: (id: string) => string = (id) => id): string[] {
  return [...new Set(ids.map(idOf))];
}
