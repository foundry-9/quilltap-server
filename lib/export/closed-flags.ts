/**
 * How a `.qtap` bundle says that a file is closed to characters when its text
 * would not say so under its name.
 *
 * A Markdown file's flags are read from its own frontmatter wherever it is
 * written. A text file that was closed as a hard link or a copy of one
 * (`notes.txt` of `notes.md`) has only the flags of its link (`flagsToClose`,
 * `lib/mount-index/hard-link-names.ts`), so its record carries them. They are
 * only ever `false`: a bundle can close a file, and never open one.
 *
 * @module lib/export/closed-flags
 */

import { isClosedBeyondPath, type DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { flagsOf, flagsToClose } from '@/lib/mount-index/hard-link-names';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import type { ExportedClosedFlags } from './types';

/** What a file's record carries of its link's flags; nothing for a file whose path or text says it. */
export function exportedClosedFlags(
  link: Pick<DocMountFileLinkWithContent, 'relativePath' | 'allowEmbed' | 'allowCharacterRead' | 'allowCharacterWrite'> | undefined,
): ExportedClosedFlags {
  if (!link || !isClosedBeyondPath(link.relativePath, flagsOf(link))) return {};
  return flagsToClose(link.relativePath, flagsOf(link)) as ExportedClosedFlags;
}

/** The closed flags a record carries, for a reader that builds its own record of it: each only where it is `false`. */
export function carriedClosedFlags(record: ExportedClosedFlags): ExportedClosedFlags {
  return {
    ...(record.allowEmbed === false ? { allowEmbed: false } : {}),
    ...(record.allowCharacterRead === false ? { allowCharacterRead: false } : {}),
    ...(record.allowCharacterWrite === false ? { allowCharacterWrite: false } : {}),
  };
}

/**
 * What a bundle's record closes, for the writer (`closedAs`), or undefined when
 * it closes nothing. A bundle is a file from outside, so only a literal `false`
 * counts. What characters may not read they may not write either, nor is it embedded.
 */
export function bundledClosedAs(record: ExportedClosedFlags): DocumentPolicy | undefined {
  const characterRead = record.allowCharacterRead !== false;
  const policy = {
    embed: characterRead && record.allowEmbed !== false,
    characterRead,
    characterWrite: characterRead && record.allowCharacterWrite !== false,
  };
  return policy.embed && policy.characterRead && policy.characterWrite ? undefined : policy;
}
