/**
 * The one comparison of two tag names.
 *
 * A tag is known by the name a person gave it. Two names are the same when they
 * differ only in capitals, in the spaces around them, or in how Unicode spells
 * a letter (one character, or a letter and its accent). The tags repository
 * finds a tag by it (so the create and rename routes and the character cards do
 * too), and so do every import and Import as New Data.
 *
 * Pure, with no imports: `architecture/layers.json` places this file in the
 * core layer, because the repository (data) compares by it.
 *
 * @module tags/name
 */

/** What two tag names are compared by, and what a new tag's `nameLower` holds. */
export const tagNameKey = (name: string): string => name.trim().toLowerCase().normalize('NFC');

/** The tags of one list, by name. */
export class TagsByName<T extends { name: string }> {
  /**
   * By the lower-cased name as it is spelled. Tags from before this rule can
   * share a key; of those, the one spelled as asked is the one meant.
   */
  private readonly spelled = new Map<string, T>();
  private readonly byKey = new Map<string, T>();

  constructor(tags: Iterable<T> = []) {
    for (const tag of tags) this.add(tag);
  }

  /** A name that is taken keeps the tag it has. */
  add(tag: T): void {
    const spelled = tag.name.toLowerCase();
    if (!this.spelled.has(spelled)) this.spelled.set(spelled, tag);
    const key = tagNameKey(tag.name);
    if (!this.byKey.has(key)) this.byKey.set(key, tag);
  }

  find(name: string): T | undefined {
    return this.spelled.get(name.toLowerCase()) ?? this.byKey.get(tagNameKey(name));
  }
}
