/**
 * Whether a stored caption is a label rather than a description.
 *
 * Generated pictures used to carry a stub in their description column — the
 * story-background job wrote `Story background for: <scene or title>`, the
 * wardrobe job `<item> — wardrobe portrait` (bug 132). A label says what the
 * picture is *for*, not what it *shows*, so it must never be handed back as
 * what a vision model saw. `generated-file-row.ts` no longer writes one and a
 * migration cleared the ones it found, but an import from an older export can
 * still bring them in.
 *
 * This is the one predicate for the question: `describe_image` asks it before
 * reusing a stored description for a `look: true` call (#661). Nothing else
 * keeps its own list of label forms.
 *
 * Client-safe (no repository reads).
 *
 * @module files/description-label
 */

/** The stub forms bug 132 found, as patterns over the trimmed caption. */
const LABEL_PATTERNS: readonly RegExp[] = [
  /^Story background for:\s/i,
  /\s[—–-]\s*wardrobe portrait$/i,
];

/**
 * True when `description` is one of the known label stubs (after trimming);
 * false for any other text, and for blank or missing text.
 */
export function isDescriptionLabel(description: string | null | undefined): boolean {
  const text = description?.trim();
  if (!text) return false;
  return LABEL_PATTERNS.some((pattern) => pattern.test(text));
}
