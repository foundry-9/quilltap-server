/**
 * File effects — where a custom tool's `file` effects land.
 *
 * A filing writes one document into a store: a researched answer kept so the
 * next run finds it, or anything else an author wants on record. The pure core
 * (`resolveEffects` in `./custom-tools`) has already decided whether each one
 * fires and rendered its title and content; this module decides where the
 * document goes, names it, and writes it.
 *
 * ## Doctrine
 *
 * - **The destination is an owner's store, and only `resolveOwnerStore` finds
 *   it.** `project` is the chat's project, `character` is the rolling
 *   character's vault, `general` is Quilltap General. The project roster does
 *   not gate the write: filing is the author's declared act, not the
 *   character's own file access.
 * - **The engine names the file.** `<folder>/<date> <title> <suffix>.md`,
 *   where the folder is the author's literal (checked again here), the title
 *   is cleaned to letters, digits, spaces and hyphens, and the suffix is four
 *   random hex characters. No path is built from text a character or a model
 *   supplied, and the suffix means a filing never has to ask whether a name is
 *   taken and never overwrites — which matters in the job child, where a
 *   write cannot be read back in the same turn.
 * - **The write goes through the document core** (`writeDocument`), the door
 *   the `doc_*` tools use, so the store's refresh and indexing follow.
 * - **No policy keys.** The frontmatter is provenance for the operator
 *   (`source: custom-tool`, the tool, the chat, the character, the instant).
 *   The engine sets no `embed` / `character_read` / `character_write`, so a
 *   filed document is read, embedded and searched like any other.
 * - **Never throws.** A skipped filing (no project, nobody rolled, an archived
 *   character, no General store) is logged at debug with its reason; a failed
 *   one at warn. Either way the roll stands and the filing drops from the
 *   applied list.
 * - **No Librarian post.** The filing is Pascal's, recorded in the run's
 *   effects.
 *
 * Job-child safe: reads pass through, the write is buffered like any other and
 * lands when the job commits, and nothing here reads back what it wrote.
 *
 * @module lib/pascal/file-effects
 */

import { randomBytes } from 'node:crypto';

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { getRepositories } from '@/lib/repositories/factory';
import { resolveOwnerStore, type OwnerStore } from '@/lib/mount-index/reach';
import { resolveDocEditPath } from '@/lib/doc-edit/path-resolver';
import { uriForResolvedPath } from '@/lib/doc-edit/uri-producers';
import { serializeFrontmatter } from '@/lib/doc-edit/markdown-parser';
import { writeDocument } from '@/lib/documents/core';
import { memoryDateStamp } from '@/lib/memory/time/clock';
import { fileFolderProblems, type FileEffectStore } from './custom-tool.types';
import type { ResolvedFiling } from './custom-tools';
import type { AppliedEffect, ApplyCustomToolEffectsParams } from './side-effects';

const CONTEXT = 'pascal.file-effects';

/** Longest cleaned title a file name carries, in characters. */
export const FILED_TITLE_MAX_LENGTH = 80;

/** Longest heading a filed document carries, in characters. */
const FILED_HEADING_MAX_LENGTH = 200;

/** The `target` an applied filing records in `pascalMeta.effects`. */
export type FileEffectTarget = `file.${FileEffectStore}`;

/** An applied effect with the index of the definition effect that produced it, for ordering. */
export interface IndexedAppliedEffect {
  index: number;
  applied: AppliedEffect;
}

export interface ApplyFileEffectsParams {
  userId: string;
  chatId: string;
  /** The tool's identity (`definition.name`): the frontmatter's `tool`, and the file name's last resort. */
  toolName: string;
  /** The tool's display title, for the frontmatter and for a document whose title rendered empty. */
  toolTitle: string;
  /** The chat's project, when it has one. null → `project` filings skip. */
  projectId: string | null;
  /** The chat's title, for the frontmatter. */
  chatTitle: string | null;
  /** The rolling character. null → `character` filings skip. */
  characterId: string | null;
  /** The rolling character's name, for the frontmatter. */
  characterName: string | null;
  /** The run's one clock reading. */
  nowMs: number;
  filings: Array<{ index: number; file: ResolvedFiling }>;
  /** Told of a filing that its store refused ({@link ApplyCustomToolEffectsParams.onStoreShut}). */
  onStoreShut?: ApplyCustomToolEffectsParams['onStoreShut'];
}

/**
 * A title made safe for a file name: everything but letters, digits, spaces
 * and hyphens removed, whitespace collapsed, clipped to
 * {@link FILED_TITLE_MAX_LENGTH}. Empty when nothing is left. Pure.
 */
export function cleanFiledTitle(title: string): string {
  return title
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, FILED_TITLE_MAX_LENGTH)
    .trim();
}

/**
 * The name the engine gives a filed document, without its folder:
 * `<date> <title> <suffix>.md`. The title falls back to the tool's name when
 * cleaning leaves nothing. Pure.
 */
export function filedDocumentName(args: { date: string; title: string; toolName: string; suffix: string }): string {
  const title = cleanFiledTitle(args.title) || args.toolName;
  return `${args.date} ${title} ${args.suffix}.md`;
}

/** Four random hex characters — the part of a file name that makes it new every time. */
function randomSuffix(): string {
  return randomBytes(2).toString('hex');
}

/** The date a run happened on, on the operator's calendar (the UTC day if that cannot be read). */
function filedDate(nowMs: number): string {
  const iso = new Date(nowMs).toISOString();
  return memoryDateStamp(iso) ?? iso.slice(0, 10);
}

/**
 * The document a filing writes: provenance frontmatter, the title as a
 * heading, then the content. Pure.
 *
 * The frontmatter carries no policy key. `character` is absent for a run
 * nobody made.
 */
export function buildFiledDocument(args: {
  toolName: string;
  toolTitle: string;
  chatId: string;
  chatTitle: string | null;
  characterName: string | null;
  nowMs: number;
  title: string;
  content: string;
}): string {
  const heading =
    args.title.replace(/\s+/g, ' ').trim().slice(0, FILED_HEADING_MAX_LENGTH).trim() || args.toolTitle;
  const frontmatter = serializeFrontmatter({
    source: 'custom-tool',
    tool: args.toolName,
    tool_title: args.toolTitle,
    chat: args.chatId,
    ...(args.chatTitle?.trim() ? { chat_title: args.chatTitle.trim() } : {}),
    ...(args.characterName?.trim() ? { character: args.characterName.trim() } : {}),
    filed_at: new Date(args.nowMs).toISOString(),
  });
  return `${frontmatter}\n# ${heading}\n\n${args.content.trim()}\n`;
}

/** Where one store's filings go this run, or why they go nowhere. */
type Destination = { ok: true; store: OwnerStore } | { ok: false; reason: string };

/**
 * Resolve a filing's destination. Only a writer passes `ensure`, and this is
 * one: a missing project store is provisioned and the folder made.
 */
async function resolveDestination(
  params: ApplyFileEffectsParams,
  store: FileEffectStore,
  folder: string
): Promise<Destination> {
  const ownerId = store === 'project' ? params.projectId : store === 'character' ? params.characterId : null;
  if (store === 'project' && !ownerId) return { ok: false, reason: 'the chat has no project' };
  if (store === 'character' && !ownerId) return { ok: false, reason: 'nobody in particular made the run' };

  const owned = await resolveOwnerStore(store, ownerId, getRepositories(), {
    ensure: { folder, onFolderFailure: 'throw' },
    archived: 'refuse',
    context: 'pascal-file-effect',
  });
  if (owned) return { ok: true, store: owned };

  return {
    ok: false,
    reason:
      store === 'project'
        ? 'the project has no store to file into'
        : store === 'character'
          ? 'the character is archived, or has no vault'
          : 'Quilltap General is not available',
  };
}

/**
 * Apply a run's filings. Returns one entry per document written, in effect
 * order, each tagged with its effect's index. Never throws.
 */
export async function applyFileEffects(params: ApplyFileEffectsParams): Promise<IndexedAppliedEffect[]> {
  const { chatId, toolName, filings } = params;
  if (filings.length === 0) return [];

  const applied: IndexedAppliedEffect[] = [];
  const date = filedDate(params.nowMs);
  // One resolution per (store, folder) a run: two filings into one folder
  // share it, and a store that cannot be reached is asked once.
  const destinations = new Map<string, Destination>();

  for (const { index, file } of filings) {
    const skip = (reason: string): void => {
      logger.debug('Custom tool filing skipped', {
        context: CONTEXT,
        chatId,
        tool: toolName,
        effectIndex: index,
        store: file.store,
        reason,
      });
    };

    // Load-time validation rejects a bad folder; this is the last look before
    // a path is made of it.
    const folderProblems = fileFolderProblems(file.folder);
    if (folderProblems.length > 0) {
      skip(`the folder is not usable: ${folderProblems.join('; ')}`);
      continue;
    }

    try {
      const key = `${file.store}\u0000${file.folder.toLowerCase()}`;
      let destination = destinations.get(key);
      if (!destination) {
        destination = await resolveDestination(params, file.store, file.folder);
        destinations.set(key, destination);
      }
      if (!destination.ok) {
        skip(destination.reason);
        continue;
      }

      const name = filedDocumentName({ date, title: file.title, toolName, suffix: randomSuffix() });
      const relativePath = `${file.folder}/${name}`;
      // The engine's own write, not a character's: the store is the one the
      // owner resolver just named, addressed by id.
      const resolved = await resolveDocEditPath('document_store', relativePath, {
        mountPoint: destination.store.mountPointId,
        operatorOverride: true,
      });
      const document = buildFiledDocument({
        toolName,
        toolTitle: params.toolTitle,
        chatId,
        chatTitle: params.chatTitle,
        characterName: params.characterName,
        nowMs: params.nowMs,
        title: file.title,
        content: file.content,
      });
      await writeDocument(resolved, document);

      // The published address names the store; it never says `self`.
      const address = (await uriForResolvedPath(resolved)) || relativePath;
      applied.push({ index, applied: { target: `file.${file.store}` satisfies FileEffectTarget, next: address } });
      logger.debug('Custom tool document filed', {
        context: CONTEXT,
        chatId,
        tool: toolName,
        effectIndex: index,
        store: file.store,
        mountPointId: destination.store.mountPointId,
        address,
      });
    } catch (error) {
      if (isStoreShut(error)) params.onStoreShut?.('file');
      logger.warn('Custom tool filing failed; skipped', {
        context: CONTEXT,
        chatId,
        tool: toolName,
        effectIndex: index,
        store: file.store,
        error: getErrorMessage(error),
      });
    }
  }

  return applied;
}
