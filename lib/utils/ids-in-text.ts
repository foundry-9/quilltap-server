/** A record's id as it is written anywhere in a text. */
const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Every record id that a stored text names, wherever it stands in it. For a
 * caller that deletes what nothing names: it reads damaged JSON as well as sound
 * JSON, and an entry of an odd form as well as a usual one. It may name too much,
 * never too little, unless the id itself is cut off. One pass over the text.
 */
export function idsInText(text: string | null | undefined): Set<string> {
  return new Set((text?.match(ID) ?? []).map((id) => id.toLowerCase()));
}
