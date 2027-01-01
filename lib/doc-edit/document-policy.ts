/**
 * Per-document policy frontmatter (`embed`, `character_read`, `character_write`)
 *
 * A mounted markdown document may carry three frontmatter properties that
 * govern how Quilltap treats it:
 *
 *   - `embed`          — whether the document is embedded for semantic retrieval
 *   - `character_read` — whether any LLM character may read it (doc_ tools + RAG)
 *   - `character_write`— whether any LLM character may mutate it (doc_ tools)
 *
 * Each **defaults to `true`** and is only `false` when the frontmatter says so.
 * Values may be quoted strings (`"false"`) or bare YAML (`false`); coercion is
 * case-insensitive and treats `false`/`no`/`0`/`off`/`n` as false, with absent
 * or unrecognized values falling back to the permissive default.
 *
 * This module is the SINGLE SOURCE OF TRUTH for coercing those three flags off
 * frontmatter. Every indexer / migration / tool gate that needs them imports
 * the helpers here rather than re-deriving the coercion — that drift is exactly
 * what bit `enabled`-style flags elsewhere.
 *
 * The flags are persisted on the `doc_mount_file_links` row (positive-sense
 * `allow*` columns) so the scheduler and RAG path read them without re-parsing
 * disk on every call; see the columns' semantics in DDL.md.
 *
 * A link's policy is a function of its path as well as its content:
 * {@link policyFor} is the one door every indexer and writer asks. A file under
 * a store's `Disguises/` folder is closed to characters and never embedded,
 * whatever its type or frontmatter says (`docs/developer/features/complete/disguises.md`,
 * "Keeping characters out of `Disguises/`"). `policyFromContent` is its
 * frontmatter half, called from nowhere else (a grep-test holds it).
 *
 * @module doc-edit/document-policy
 */

import { parseFrontmatter } from '@/lib/doc-edit/markdown-parser';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { isDiagramFilePath } from '@/lib/markdown/diagrams';

export interface DocumentPolicy {
  /** Embed for semantic retrieval. Default true. */
  embed: boolean;
  /** Readable by LLM characters (doc_ read tools, listing, RAG). Default true. */
  characterRead: boolean;
  /** Mutable by LLM characters (doc_ write/move/delete tools). Default true. */
  characterWrite: boolean;
}

export const DEFAULT_DOCUMENT_POLICY: DocumentPolicy = {
  embed: true,
  characterRead: true,
  characterWrite: true,
};

const FALSE_TOKENS = new Set(['false', 'no', '0', 'off', 'n']);
const TRUE_TOKENS = new Set(['true', 'yes', '1', 'on', 'y']);

/**
 * Coerce a frontmatter value to a policy boolean.
 *
 * Treats the QUOTED-STRING forms (`"false"`/`"no"`/`"0"`/`"off"`/`"n"`) and the
 * bare YAML `false`/`0` as false; absent or anything-else as the permissive
 * default. Case-insensitive, whitespace-trimmed.
 *
 * @param value    The raw frontmatter value (any YAML-parsed type)
 * @param fallback The default when the value is absent or unrecognized (true)
 */
export function coercePolicyBool(value: unknown, fallback = true): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === '') return fallback;
    if (FALSE_TOKENS.has(v)) return false;
    if (TRUE_TOKENS.has(v)) return true;
    return fallback; // unrecognized string → default
  }
  return fallback;
}

/**
 * Read the three policy flags from already-parsed frontmatter data.
 *
 * `character_read` is the master gate: a document characters cannot read can be
 * neither retrieved (embedded) nor written. So when `character_read` is false
 * the other two are forced false regardless of what they say — the cascade is
 * materialized HERE, once, so every downstream consumer (persisted `allow*`
 * columns, the embedding scheduler, RAG, the doc_ gates) inherits the effective
 * policy without re-deriving it. When `character_read` is true the `embed` and
 * `character_write` settings stand on their own.
 */
export function policyFromFrontmatterData(
  data: Record<string, unknown> | null
): DocumentPolicy {
  if (!data) return { ...DEFAULT_DOCUMENT_POLICY };
  const characterRead = coercePolicyBool(data['character_read']);
  return {
    embed: characterRead && coercePolicyBool(data['embed']),
    characterRead,
    characterWrite: characterRead && coercePolicyBool(data['character_write']),
  };
}

/**
 * Parse raw file text → policy. Non-markdown / no-frontmatter / malformed
 * frontmatter all fall back to the permissive all-true default.
 *
 * IMPORTANT: pass the RAW file content that still contains the frontmatter
 * block, not the frontmatter-stripped plain text used for chunking.
 *
 * A file saved on Windows (a byte order mark, `\r\n` line ends) says the same
 * as any other: `parseFrontmatter` reads those too.
 */
export function policyFromContent(content: string): DocumentPolicy {
  try {
    const { data } = parseFrontmatter(content);
    return policyFromFrontmatterData(data);
  } catch {
    return { ...DEFAULT_DOCUMENT_POLICY };
  }
}

/** What every file under `Disguises/` gets: closed to characters, never embedded. */
export const CLOSED_DOCUMENT_POLICY: DocumentPolicy = {
  embed: false,
  characterRead: false,
  characterWrite: false,
};

/** Both policies at once: whatever either of them closes is closed. */
export function strictestPolicy(a: DocumentPolicy, b: DocumentPolicy): DocumentPolicy {
  return {
    embed: a.embed && b.embed,
    characterRead: a.characterRead && b.characterRead,
    characterWrite: a.characterWrite && b.characterWrite,
  };
}

/**
 * Whether characters may read a Markdown document the database holds, by its own
 * text and folder, which is what the flags of its entry are made of. For a caller
 * that puts documents into a character's prompt and has their text in hand: it asks
 * nothing of the index, so it is right for a text the same job has just written too.
 */
export function isMarkdownOpenToCharacters(document: { relativePath: string; content?: string | null }): boolean {
  return policyFor(document.relativePath, 'markdown', document.content ?? '').characterRead;
}

/**
 * Whether a file is closed in a way its path does not ask for: a file that is
 * not Markdown and holds the text of one that was (`notes.txt`, once a hard link
 * of `notes.md`, or a copy of it). The flags are then all that says so, so
 * whoever reads new text for such a file reads its frontmatter as Markdown
 * ({@link policyFor} with the type `markdown`): a save leaves it closed until
 * the person takes the line out, as in a Markdown file. Always false under
 * `Disguises/`, where the path closes everything and the flags say nothing of the text.
 */
export function isClosedBeyondPath(relativePath: string, flags: DocumentPolicy): boolean {
  const own = policyFor(relativePath, null, null);
  return (own.embed && !flags.embed) || (own.characterRead && !flags.characterRead) || (own.characterWrite && !flags.characterWrite);
}

/**
 * What a diagram file gets: characters read and edit it with the doc tools
 * (and `doc_grep` searches it), but its source is never embedded.
 */
export const DIAGRAM_FILE_POLICY: DocumentPolicy = {
  embed: false,
  characterRead: true,
  characterWrite: true,
};

/**
 * Whether a file is closed to embedding by what was asked for it, and not only by its
 * type. A diagram (`.svg`, `.mmd`, …) is never embedded because its source is code
 * ({@link DIAGRAM_FILE_POLICY}), which nobody asked for; one that characters may not
 * read either is closed like any other.
 */
export function isClosedToEmbeddingByRequest(
  link: { relativePath: string; allowEmbed?: boolean; allowCharacterRead?: boolean },
): boolean {
  if (link.allowEmbed !== false) return false;
  return link.allowCharacterRead === false || !isDiagramFilePath(link.relativePath);
}

/**
 * Whether a picture is closed to embedding by more than its type, so that Quilltap
 * does not send it to a vision model of its own accord. That an `.svg` is never
 * embedded as code says nothing of the picture ({@link isClosedToEmbeddingByRequest}).
 */
export const isPictureClosed = isClosedToEmbeddingByRequest;

/**
 * The policy of the file at `relativePath`: the one door for the link flags.
 *
 *   - Under a store's `Disguises/` folder (any depth, any file type): closed
 *     ({@link CLOSED_DOCUMENT_POLICY}).
 *   - Markdown with content: its frontmatter ({@link policyFromContent}).
 *   - A diagram file (`.svg`, `.mmd`, `.dot`, …): open to characters, never
 *     embedded ({@link DIAGRAM_FILE_POLICY}; #768).
 *   - Anything else: the permissive default.
 *
 * `fileType` is the location's file type (`'markdown'`, `'txt'`, `'blob'`, …);
 * `content` the RAW text, frontmatter included, when there is any.
 */
export function policyFor(
  relativePath: string | null | undefined,
  fileType: string | null | undefined,
  content: string | null | undefined
): DocumentPolicy {
  if (isUnderDisguisesFolder(relativePath)) return { ...CLOSED_DOCUMENT_POLICY };
  if (fileType === 'markdown' && typeof content === 'string') return policyFromContent(content);
  if (isDiagramFilePath(relativePath)) return { ...DIAGRAM_FILE_POLICY };
  return { ...DEFAULT_DOCUMENT_POLICY };
}
