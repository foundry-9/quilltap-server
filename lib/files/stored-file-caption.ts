/**
 * A stored file's caption: its link's description.
 *
 * §5.5 maps `files.description` to the link's caption. Auto-describe and an
 * upload with a caption write the link's; refactor 4.17 Phase 11 copied every
 * older `files` row's description onto its link where the link's was empty
 * (`move-file-row-facts-onto-links-v1`) before the table was dropped, so the
 * link's own description is the whole answer. Every reader that shows or
 * reuses "what this picture shows" asks here, so a caption is read one way.
 *
 * Client-safe (no repository reads).
 *
 * @module files/stored-file-caption
 */

/** A link, as far as its caption goes. */
export interface CaptionedLink {
  id: string;
  description?: string | null;
}

/** A link's caption: its own description when it has text, else null. */
export function storedFileCaption(link: CaptionedLink): string | null {
  return link.description?.trim() ? link.description : null;
}

/** {@link storedFileCaption} for many links, keyed by link id. */
export function storedFileCaptions(links: ReadonlyArray<CaptionedLink>): Map<string, string | null> {
  return new Map(links.map((link) => [link.id, storedFileCaption(link)]));
}
