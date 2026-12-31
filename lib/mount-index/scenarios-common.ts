/**
 * Scenarios — shared file-IO primitives.
 *
 * Every file-backed scope is addressed through `resolveScenarioLocation`
 * (`lib/scenarios/location.ts`), which wraps these helpers: General, each
 * project's official store and each group's official store. (A character's
 * vault has its own file shape and is written through the characters
 * repository; see the location.)
 *
 * The store scopes follow the same on-disk shape: plain markdown files at
 * `<folder>/<filename>.md` with optional YAML frontmatter:
 *
 *   ---
 *   name: Optional Display Name        # overrides filename (without .md) as the title
 *   description: Optional subtitle      # one-line summary shown in the new-chat dropdown
 *   isDefault: true                     # marks this as the scope's default (one wins)
 *   archived: true                      # hidden from every list unless "Show archived"
 *   ---
 *   <body — delivered to the LLM as `chat.scenarioText`>
 *
 * Default-conflict semantics: if multiple files set `isDefault: true`, the
 * alphabetically-first filename wins. Losers are reported as `isDefault: false`
 * in the API response; the file frontmatter on disk is NOT auto-rewritten (the
 * surfaced warning lets the user fix it).
 *
 * Archived semantics: `archived: true` hides a scenario from every list and
 * picker unless the caller opts in with `includeArchived`. Absence of the key
 * means active — an archived file is written with `archived: true`, an active
 * one omits the key entirely. Archived scenarios never win default resolution,
 * even when they are being listed. A location's `read` deliberately ignores
 * the flag so a chat whose scenario was archived mid-life keeps resolving.
 *
 * @module mount-index/scenarios-common
 */

import { resolveFileItemId } from '@/lib/utils/stable-uuid';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { guardDocumentWrites, writeDatabaseDocument, type DocumentToWrite } from '@/lib/mount-index/database-store';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { afterSaving } from '@/lib/mount-index/save-each';
import { sameStorePath } from '@/lib/mount-index/store-path-fold';
import {
  parseFrontmatter,
  serializeFrontmatter,
  updateFrontmatterInContent,
} from '@/lib/doc-edit/markdown-parser';
import type { DocMountDocumentWithLink as DocMountDocument } from '@/lib/database/repositories/doc-mount-documents.repository';
import { sortScenarios } from '@/lib/scenarios/sort';
import { getErrorMessage } from '@/lib/error-utils';

/** The folder every scope keeps its scenarios in. */
export const SCENARIOS_FOLDER = 'Scenarios';

// ============================================================================
// Request-body schemas (shared by every scenario scope's API routes)
// ============================================================================

/** POST body for creating a scenario — shared by the general, group and
 *  project collection routes. (The character-scoped route has its own,
 *  genuinely different schema.) */
export const createScenarioSchema = z.object({
  /** Desired filename without `.md` extension. Will be sanitised. */
  filename: z.string().min(1).max(100),
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(500).optional(),
  isDefault: z.boolean().optional(),
  archived: z.boolean().optional(),
  body: z.string().min(1, 'Scenario body cannot be empty'),
});

/** PUT body for updating a scenario's content + frontmatter. */
export const updateScenarioSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(500).optional(),
  isDefault: z.boolean().optional(),
  /** Omit to leave the current archived state alone; the serializer rewrites
   *  the whole file, so an unmentioned flag would otherwise be dropped. */
  archived: z.boolean().optional(),
  body: z.string().min(1, 'Scenario body cannot be empty'),
});

/** POST ?action=rename body. */
export const renameScenarioSchema = z.object({
  newFilename: z.string().min(1).max(100),
});

export interface ParsedScenario {
  /**
   * The scenario's id: its frontmatter `id` when present, else derived from
   * mount and path (`resolveFileItemId`). One rule on every tier, so a
   * scenario moved between tiers keeps its id.
   */
  id: string;
  /** Relative path inside the mount point, e.g. `Scenarios/welcome.md`. */
  path: string;
  /** Filename inside the folder, without the `.md` extension. */
  filename: string;
  /** Display title — frontmatter `name` if present, else filename. */
  name: string;
  /** Optional one-line description from frontmatter. */
  description?: string;
  /** True when this scenario is the effective default after conflict resolution. */
  isDefault: boolean;
  /** True when the file's frontmatter set `isDefault: true`, regardless of conflict resolution. */
  rawIsDefault: boolean;
  /** True when the file's frontmatter set `archived: true`. Absence means active. */
  archived: boolean;
  /** Scenario body — content after frontmatter, trimmed. */
  body: string;
  lastModified: string;
  createdAt: string;
  updatedAt: string;
}

export interface ListScenariosResult {
  scenarios: ParsedScenario[];
  warnings: string[];
}

/**
 * Coerce a frontmatter `archived` value. Truthy only for a real `true` or the
 * string `"true"` — mirrors how `isDefault` is read. Absence means active.
 */
function isArchivedFrontmatter(data: Record<string, unknown> | null): boolean {
  if (!data) return false;
  return data.archived === true || data.archived === 'true';
}

/**
 * Read the `archived` flag straight off raw file content. PUT handlers use this
 * to preserve the flag when the request body doesn't mention `archived` — the
 * serializer rewrites the whole file, so an unmentioned flag would otherwise be
 * silently dropped and the scenario would un-archive itself on the next edit.
 */
export function isScenarioContentArchived(content: string): boolean {
  return isArchivedFrontmatter(parseFrontmatter(content).data);
}

/**
 * Parse a single Scenarios/*.md file. Returns null if the file has no usable
 * body (empty bodies are skipped). `rawIsDefault` reflects the file's own
 * frontmatter; `isDefault` is set by the caller after conflict resolution.
 */
export function parseScenarioDoc(doc: DocMountDocument): ParsedScenario | null {
  const content = doc.content;
  const parsed = parseFrontmatter(content);

  let frontmatterName: string | undefined;
  let frontmatterDescription: string | undefined;
  let rawIsDefault = false;
  if (parsed.data) {
    if (typeof parsed.data.name === 'string' && parsed.data.name.trim().length > 0) {
      frontmatterName = parsed.data.name.trim();
    }
    if (typeof parsed.data.description === 'string' && parsed.data.description.trim().length > 0) {
      frontmatterDescription = parsed.data.description.trim().slice(0, 500);
    }
    rawIsDefault = parsed.data.isDefault === true;
  }
  const archived = isArchivedFrontmatter(parsed.data);

  const body = content.slice(parsed.bodyStartOffset).trim();

  if (body.length === 0) {
    logger.warn('Scenario file body is empty; skipping', {
      mountPointId: doc.mountPointId,
      relativePath: doc.relativePath,
    });
    return null;
  }

  const fileNameNoExt = doc.fileName.replace(/\.md$/i, '');

  return {
    id: resolveFileItemId(parsed.data?.id, 'scenario', doc.mountPointId, doc.relativePath),
    path: doc.relativePath,
    filename: fileNameNoExt,
    name: (frontmatterName ?? fileNameNoExt).slice(0, 200),
    ...(frontmatterDescription !== undefined && { description: frontmatterDescription }),
    isDefault: rawIsDefault,
    rawIsDefault,
    archived,
    body,
    lastModified: doc.lastModified,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * Turn one folder's already-fetched documents into a scenario list sorted by
 * title (then filename, leading "The" ignored) with default-conflict
 * resolution applied — what every scenario
 * location's `list` runs, shared with the instance-wide lister (which fetches
 * every owner's documents in a single query and buckets them by mount).
 *
 * `parse` is the scope's parser: `parseScenarioDoc` for the store tiers, the
 * vault parser for a character's vault. A parser may set `rawIsDefault` from
 * something other than frontmatter (a character's default is a column).
 */
export function buildScenarioList(
  docs: DocMountDocument[],
  parse: (doc: DocMountDocument) => ParsedScenario | null,
  options: { includeArchived?: boolean } = {},
  logContext: Record<string, unknown> = {},
): ListScenariosResult {
  const sorted = [...docs].sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  const parsed: ParsedScenario[] = [];
  for (const doc of sorted) {
    const scenario = parse(doc);
    if (!scenario) continue;
    if (scenario.archived && !options.includeArchived) continue;
    parsed.push(scenario);
  }

  const warnings: string[] = [];
  let defaultClaimed = false;
  const offenders: string[] = [];
  for (const scenario of parsed) {
    // An archived scenario never wins — not even when it is being listed.
    if (scenario.archived) {
      scenario.isDefault = false;
      continue;
    }
    if (scenario.rawIsDefault) {
      if (!defaultClaimed) {
        defaultClaimed = true;
        scenario.isDefault = true;
      } else {
        scenario.isDefault = false;
        offenders.push(scenario.filename);
      }
    }
  }
  if (offenders.length > 0) {
    const winner = parsed.find(s => s.isDefault)?.filename ?? '<none>';
    warnings.push(
      `Multiple scenarios mark themselves as default; using "${winner}". ` +
      `These are also marked default but are being ignored: ${offenders.map(o => `"${o}"`).join(', ')}.`,
    );
    logger.warn('Scenarios: multiple isDefault: true entries', {
      ...logContext,
      winner,
      offenders,
    });
  }

  // Default resolution above walks path order; the list itself is shown in
  // title order (`lib/scenarios/sort.ts`).
  const scenarios = sortScenarios(parsed, (s) => ({ title: s.name, filename: s.filename, path: s.path }));
  logger.debug('Scenarios: built list', { ...logContext, count: scenarios.length });

  return { scenarios, warnings };
}

/** The documents of a folder that say they are the default and are not `keep`, each as it reads without. */
function demotionsOf(docs: readonly DocMountDocument[], keep: string | null): DocumentToWrite[] {
  return docs
    .filter((doc) => !(keep !== null && sameStorePath(doc.relativePath, keep)) && parseFrontmatter(doc.content).data?.isDefault === true)
    .map((doc) => ({ relativePath: doc.relativePath, content: updateFrontmatterInContent(doc.content, { isDefault: false }) }));
}

const scenarioDocs = (mountPointId: string, folderName: string) =>
  getRepositories().docMountDocuments.findManyByMountPointsInFolder([mountPointId], folderName, '.md');

/**
 * For whoever saves a scenario that is to be the default, before the save: refuse
 * it when the scenario itself, or one that is the default now, could not be
 * written (a store that takes no write, or a hard link into one).
 */
export async function guardScenarioDefault(mountPointId: string, scenario: DocumentToWrite, folderName: string): Promise<void> {
  await guardDocumentWrites(
    mountPointId,
    [scenario, ...demotionsOf(await scenarioDocs(mountPointId, folderName), scenario.relativePath)],
    'scenarios.default',
  );
}

/**
 * Set a single file as the scope's default, or clear the default when
 * `defaultPath` is null. Sequenced multi-file write:
 *   1. Set `isDefault: true` on the chosen file (skipped when clearing).
 *   2. Demote any other files that had `isDefault: true` to `isDefault: false`.
 *
 * A store that takes no write refuses all of it: every file is asked about before
 * the first is written. One that is switched off in between stops it, and the error
 * says what was saved. Any other failure to demote leaves the
 * alphabetical-tiebreaker rule to handle the consequence (a soft warning surfaces
 * to the user).
 *
 * @throws FrontmatterUnreadableError when the chosen file has frontmatter that
 *   cannot be read. Nothing is changed: the old default stays.
 */
export async function setScenarioDefaultInFolder(
  mountPointId: string,
  defaultPath: string | null,
  folderName: string,
): Promise<void> {
  const docs = await scenarioDocs(mountPointId, folderName);

  const chosen = docs.find((doc) => doc.relativePath === defaultPath);
  if (defaultPath !== null && !chosen) {
    throw new Error(`Cannot set default — scenario not found: ${defaultPath}`);
  }
  const promoted = chosen ? updateFrontmatterInContent(chosen.content, { isDefault: true }) : null;
  const demotions = demotionsOf(docs, defaultPath);
  await guardDocumentWrites(
    mountPointId,
    [...(chosen && promoted !== null ? [{ relativePath: chosen.relativePath, content: promoted }] : []), ...demotions],
    'scenarios.default',
  );

  const saved: string[] = [];
  if (chosen && promoted !== null && promoted !== chosen.content) {
    await writeDatabaseDocument(mountPointId, chosen.relativePath, promoted);
    saved.push(chosen.relativePath);
  }

  for (const { relativePath, content } of demotions) {
    try {
      await writeDatabaseDocument(mountPointId, relativePath, content as string);
      saved.push(relativePath);
    } catch (error) {
      if (isStoreShut(error)) throw afterSaving(error, saved);
      logger.warn('Failed to demote a previously-default scenario; alphabetical tiebreaker will compensate', {
        mountPointId,
        folderName,
        relativePath,
        error: getErrorMessage(error),
      });
    }
  }
}

/**
 * Build the full `.md` file content for a scenario from its inputs. Pulls
 * non-empty frontmatter keys into a YAML block and concatenates the body.
 */
export function buildScenarioFileContent(input: {
  /** The scenario's stable id, written first so it survives renames and moves. */
  id?: string;
  name?: string;
  description?: string;
  isDefault?: boolean;
  archived?: boolean;
  body: string;
}): string {
  const frontmatter: Record<string, unknown> = {};
  if (input.id) {
    frontmatter.id = input.id;
  }
  if (input.name && input.name.trim().length > 0) {
    frontmatter.name = input.name.trim();
  }
  if (input.description && input.description.trim().length > 0) {
    frontmatter.description = input.description.trim();
  }
  if (input.isDefault) {
    frontmatter.isDefault = true;
  }
  // Omission means active — never write `archived: false`.
  if (input.archived) {
    frontmatter.archived = true;
  }
  const fmBlock = Object.keys(frontmatter).length > 0
    ? serializeFrontmatter(frontmatter)
    : '';
  return `${fmBlock}${fmBlock ? '\n' : ''}${input.body}`;
}

/**
 * Normalise a scenarioPath into a clean `<folderName>/<file>.md` relative
 * path. The path is taken as it stands: the router has decoded one that came in
 * a URL, and one from a body or a stored default was never encoded, so a `%` in
 * it is part of the name. Rejects `..`, `//`, and nested paths under the folder.
 */
export function resolveScenarioPath(
  scenarioPath: string,
  folderName: string,
): { ok: true; path: string } | { ok: false; error: string } {
  let candidate = scenarioPath.trim();
  if (!candidate) {
    return { ok: false, error: 'scenarioPath cannot be empty' };
  }
  if (candidate.includes('..') || candidate.includes('//')) {
    return { ok: false, error: 'Invalid scenarioPath' };
  }
  if (!candidate.startsWith(`${folderName}/`)) {
    candidate = `${folderName}/${candidate.replace(/^\/+/, '')}`;
  }
  if (!/\.md$/i.test(candidate)) {
    candidate = `${candidate}.md`;
  }
  const rest = candidate.slice(folderName.length + 1);
  if (rest.includes('/')) {
    return { ok: false, error: 'Scenarios cannot live in nested folders' };
  }
  return { ok: true, path: candidate };
}
