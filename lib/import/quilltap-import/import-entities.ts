/**
 * Conflict-strategy importers for the remaining user-data entities: tags,
 * roleplay templates, projects, chats (with messages), and memories. Memories
 * rewrite their character/chat/project/tag FKs through the id maps populated by
 * the earlier import phases; under `skip` and `overwrite` (without
 * `preserveIds`) a memory its character already holds is skipped untouched,
 * while under `duplicate` every memory inserts under a new id.
 *
 * @module import/quilltap-import/import-entities
 */

import { subjectsOfDigests, whileDigestsChange } from '@/lib/memory/commonplace-owed';
import { takeBundleCursors, restoreBundleCursors } from '@/lib/memory/extraction/cursor-bundle';
import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import type {
  Tag,
  ChatMetadata,
  Memory,
  RoleplayTemplate,
  ChatEvent,
  Project,
  Group,
} from '@/lib/schemas/types';
import { ChatEventSchema, isRetiredChatEventType } from '@/lib/schemas/types';
import { inApplyChain } from '@/lib/background-jobs/host/job-dispatcher';
import { withTransaction } from '@/lib/database/manager';
import { stripScenarioSeededSummary } from '@/lib/chat/scenario-seeded-summary';
import { withConciergeModeFromLegacy } from '@/lib/concierge/chat-override';
import { type ImportOptions, type IdMappingState, type ImportCounts, arrivalDates, countsFrom, noteWritten } from './types';
import { insertUnderPolicy, OutcomeTally } from '@/lib/backup/insert-policy';
import { settleArrivedRoom } from '@/lib/backup/arrival/room';
import { archivedRotationOf } from '@/lib/backup/chat-rotation';
import { replayTranscript, replayWhatLands, refusedRowWarnings, type ReplayOptions } from '@/lib/chat/lines/replay-transcript';
import { countChatMessages } from '@/lib/backup/chat-rows';
import { remintChatMessageIds, remapImportedMessageId, type RemintedChatMessages } from './message-id-remap';
import { findHeldMemory, idForArriving, readHeldMemories, type ArrivingMemory, type HeldMemories } from './held-memory';
import { importResolver } from './reconcile';
import { remapEntity, type IdTarget } from '@/lib/backup/id-fields';
import { withoutLegacyOwner } from '@/lib/database/legacy-owner-columns';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { withImportedGlyph, withImportedTagGlyph } from './import-glyphs';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';

const CHARACTER_TARGETS = { side: 'import' as const, targets: new Set<IdTarget>(['character']) };

const moduleLogger = logger.child({ module: 'import:quilltap-import-service' });

export async function importTags(
  tags: Tag[],
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[]
): Promise<ImportCounts> {
  const tally = new OutcomeTally();
  for (const tag of tags) {
    const { id: _, createdAt, updatedAt, ...tagData } = withImportedTagGlyph(
      withoutLegacyOwner(tag),
      `the tag "${tag.name}"`,
      warnings,
    );
    noteWritten(idMaps, tally.add(await insertUnderPolicy<Tag>({
      kind: 'tag',
      label: tag.name,
      incomingId: tag.id,
      strategy: options.conflictStrategy,
      preserveIds: options.preserveIds,
      findExisting: () => repos.tags.findById(tag.id),
      create: ({ id, duplicate }) => repos.tags.create(
        duplicate
          ? {
              ...tagData,
              name: `${tagData.name} (imported)`,
              nameLower: `${tagData.nameLower || tagData.name.toLowerCase()} (imported)`,
            }
          : tagData,
        id ? { id } : undefined
      ),
      overwrite: { update: (existing) => repos.tags.update(existing.id, tagData) },
      idMap: idMaps.tags,
      warnings,
    })));
  }
  return countsFrom(tally);
}

/**
 * Bring a pre-delimiters template's `annotationButtons` forward to the
 * delimiters shape, and drop the legacy `pluginName`. Mutates in place.
 */
function migrateLegacyTemplateFields(template: RoleplayTemplate): void {
  const templateAny = template as Record<string, unknown>;
  if (templateAny.annotationButtons && !template.delimiters?.length) {
    const oldButtons = templateAny.annotationButtons as Array<{ label?: string; abbrev?: string; prefix?: string; suffix?: string }>;
    const styleMap: Record<string, string> = {
      'Narration': 'qt-chat-narration', 'Nar': 'qt-chat-narration',
      'Internal Monologue': 'qt-chat-inner-monologue', 'Int': 'qt-chat-inner-monologue',
      'Out of Character': 'qt-chat-ooc', 'OOC': 'qt-chat-ooc',
    };
    template.delimiters = oldButtons.map(btn => {
      const prefix = btn.prefix || '';
      const suffix = btn.suffix || '';
      const name = btn.label || btn.abbrev || 'Unknown';
      const buttonName = btn.abbrev || btn.label || '?';
      const style = styleMap[btn.label || ''] || styleMap[btn.abbrev || ''] || 'qt-chat-narration';
      // A prefix with no suffix is a line-start marker (e.g. "// " OOC);
      // everything else is a wrap delimiter. Mirrors the kinds migration.
      if (prefix && !suffix) {
        return { kind: 'linePrefix' as const, name, buttonName, marker: prefix, style };
      }
      return {
        kind: 'wrap' as const,
        name,
        buttonName,
        delimiters: prefix === suffix ? prefix : ([prefix, suffix] as [string, string]),
        style,
      };
    });
    delete templateAny.annotationButtons;
  }
  delete templateAny.pluginName;
}

export async function importRoleplayTemplates(
  templates: RoleplayTemplate[],
  options: ImportOptions,
  idMaps: IdMappingState,
  globalRepos: ReturnType<typeof getRepositories>,
  warnings: string[]
): Promise<ImportCounts> {
  const tally = new OutcomeTally();
  for (const template of templates) {
    migrateLegacyTemplateFields(template);
    const { id: _, createdAt, updatedAt, isBuiltIn: _builtIn, ...templateData } = withoutLegacyOwner(template);
    noteWritten(idMaps, tally.add(await insertUnderPolicy<RoleplayTemplate>({
      kind: 'roleplay template',
      label: template.name,
      incomingId: template.id,
      strategy: options.conflictStrategy,
      preserveIds: options.preserveIds,
      findExisting: () => globalRepos.roleplayTemplates.findById(template.id),
      create: ({ id, duplicate }) => globalRepos.roleplayTemplates.create(
        {
          ...templateData,
          // A bundle never brings a built-in; those come from code.
          isBuiltIn: false,
          ...(duplicate ? { name: `${templateData.name} (imported)` } : {}),
        },
        id ? { id } : undefined
      ),
      overwrite: { update: (existing) => globalRepos.roleplayTemplates.update(existing.id, templateData) },
      // Built-ins are read-only and come from code, never from a bundle.
      refuseOverwrite: (existing) => (existing.isBuiltIn ? 'it is a built-in template' : null),
      idMap: idMaps.roleplayTemplates,
      warnings,
    })));
  }
  return countsFrom(tally);
}

export async function importProjects(
  projects: Project[],
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[]
): Promise<ImportCounts> {
  const tally = new OutcomeTally();
  for (const project of projects) {
    // userId no longer exists on Project (projects are global). createdAt /
    // updatedAt / officialMountPointId are excluded so create() generates
    // fresh values and provisions a new store — and an overwrite keeps the
    // store the project already has.
    const { id: _, createdAt, updatedAt, officialMountPointId: ___, ...projectData } = withImportedGlyph(
      project,
      'iconSvg',
      { surface: 'project', id: project.id, label: `the project "${project.name}"` },
      warnings,
    );
    noteWritten(idMaps, tally.add(await insertUnderPolicy<Project>({
      kind: 'project',
      label: project.name,
      incomingId: project.id,
      strategy: options.conflictStrategy,
      preserveIds: options.preserveIds,
      findExisting: () => repos.projects.findByIdRaw(project.id),
      create: ({ id, duplicate }) => repos.projects.create(
        duplicate ? { ...projectData, name: `${projectData.name} (imported)` } : projectData,
        id ? { id } : undefined
      ),
      overwrite: { update: (existing) => repos.projects.update(existing.id, projectData) },
      idMap: idMaps.projects,
      warnings,
    })));
  }
  return countsFrom(tally);
}

export async function importGroups(
  groups: Group[],
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[]
): Promise<ImportCounts> {
  const tally = new OutcomeTally();
  for (const group of groups) {
    // createdAt / updatedAt / officialMountPointId are excluded so create()
    // generates fresh values and provisions a new store; an overwrite keeps
    // the group's own store. The export's membership / link sidecar fields
    // are applied later, by the orchestrator.
    const {
      id: _,
      createdAt,
      updatedAt,
      officialMountPointId: ___,
      _memberCharacterIds: _members,
      _linkedStoreMountPointIds: _links,
      ...groupData
    } = withImportedGlyph(
      group as Group & { _memberCharacterIds?: string[]; _linkedStoreMountPointIds?: string[] },
      'iconSvg',
      { surface: 'group', id: group.id, label: `the group "${group.name}"` },
      warnings,
    );
    noteWritten(idMaps, tally.add(await insertUnderPolicy<Group>({
      kind: 'group',
      label: group.name,
      incomingId: group.id,
      strategy: options.conflictStrategy,
      preserveIds: options.preserveIds,
      findExisting: () => repos.groups.findByIdRaw(group.id),
      create: ({ id, duplicate }) => repos.groups.create(
        duplicate ? { ...groupData, name: `${groupData.name} (imported)` } : groupData,
        id ? { id } : undefined
      ),
      overwrite: { update: (existing) => repos.groups.update(existing.id, groupData) },
      idMap: idMaps.groups,
      warnings,
    })));
  }
  return countsFrom(tally);
}

/**
 * A bundle's transcript row as it will be inserted. Character ids inside a
 * message payload (a Carina answerer, a Host introduction, a custom announcer)
 * follow their characters through the id-field table; one the bundle did not
 * carry keeps its id.
 */
function transcriptRowToInsert(row: ChatEvent, resolveCharacters: ReturnType<typeof importResolver>): ChatEvent {
  return remapEntity('message', row, resolveCharacters, CHARACTER_TARGETS).row as ChatEvent;
}

/**
 * Why the file's transcript must not replace the one already here, or null
 * when it may (#1019). It may not when the file has messages and none of them
 * can be created: the overwrite would leave an empty chat. A file whose chat
 * has no messages is a real, empty transcript, and one with at least one good
 * message goes in with a warning for each bad one.
 *
 * Every row that is neither retired nor a `system` event (a background task's
 * accounting, not something said) counts as a message, readable or not.
 */
function transcriptRefusal(chat: ChatMetadata & { messages: ChatEvent[] }, idMaps: IdMappingState): string | null {
  const rows: unknown = chat.messages;
  let refusal: string | null = null;
  let claimed = 0;
  if (!Array.isArray(rows)) {
    refusal = 'its messages in the file cannot be read, so the existing messages were kept';
  } else {
    const messages = (rows as Array<ChatEvent | null | undefined>).filter(
      (row) => !isRetiredChatEventType(row?.type) && row?.type !== 'system'
    );
    claimed = messages.length;
    const resolveCharacters = importResolver(idMaps);
    const creatable = (row: ChatEvent | null | undefined): boolean =>
      Boolean(row) && typeof row === 'object'
      && ChatEventSchema.safeParse(transcriptRowToInsert(row as ChatEvent, resolveCharacters)).success;
    if (claimed > 0 && !messages.some(creatable)) {
      refusal = `none of its ${claimed} message(s) in the file can be read, so the existing messages were kept`;
    }
  }
  if (refusal) {
    moduleLogger.warn('Refused to overwrite a chat with a transcript that cannot be read', {
      sourceChatId: chat.id,
      claimedMessages: claimed,
    });
  }
  return refusal;
}

/**
 * Insert a chat's bundle messages, under the reminted ids when `reminted` is
 * given, or under their source ids otherwise. For a reminted chat each
 * source → new pair is recorded in `idMaps.messages` only once its row is in,
 * so a sidecar can never be pointed at a message that is not here.
 * Returns the count of messages inserted; a system event (what a background
 * task spent) goes in beside them and is not counted.
 *
 * A row that is itself at fault (its schema or a constraint refuses it) is
 * dropped with a warning. A write that fails for any other reason is a warning
 * too for a chat that is new here, which keeps the lines that are in. When the
 * chat is `replacing` one it throws, as does a transcript none of whose
 * messages landed, so that the caller's transaction puts the old transcript
 * back (#1020). It throws as well when the chat was deleted meanwhile, so that
 * the insert policy takes it for a chat that did not come in: it is not
 * counted, its id is not mapped, and no attached row or cursor follows it.
 */
async function addImportedMessages(
  newChatId: string,
  chat: ChatMetadata & { messages: ChatEvent[] },
  reminted: RemintedChatMessages | null,
  replacing: boolean,
  options: ReplayOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[]
): Promise<number> {
  const resolveCharacters = importResolver(idMaps);
  // A bundle from a version that still wrote `context-summary` rows may carry
  // them; they are skipped, not failed. `remintChatMessageIds` skips the same
  // rows, so its messages line up index for index with `sourceMessages`.
  const sourceMessages = chat.messages.filter((message) => !isRetiredChatEventType(message.type));
  const retiredSkipped = chat.messages.length - sourceMessages.length;
  if (retiredSkipped > 0) {
    moduleLogger.debug('Skipping retired chat event rows in the bundle', {
      sourceChatId: chat.id,
      skipped: retiredSkipped,
    });
  }
  const toInsert = (reminted ? reminted.messages : sourceMessages).map(
    (message) => transcriptRowToInsert(message, resolveCharacters)
  );
  const landed = reminted ? new Map<string, string>() : null;
  if (landed) idMaps.messages.set(chat.id, landed);
  moduleLogger.debug('Importing chat messages', {
    sourceChatId: chat.id,
    newChatId,
    messageCount: countChatMessages(toInsert),
    rowCount: toInsert.length,
    replacing,
    remintedMessageIds: Boolean(reminted),
    droppedMessageRefs: reminted?.droppedRefs ?? 0,
  });

  const report = replacing
    ? await replayTranscript(repos.chats, newChatId, toInsert, options)
    : await replayWhatLands(repos.chats, { id: newChatId, title: chat.title }, toInsert, options, 'import', warnings);
  if (replacing) warnings.push(...refusedRowWarnings(report, chat.title, 'import'));
  if (landed) {
    const sourceIdOf = new Map(toInsert.map((message, index) => [message.id, sourceMessages[index]?.id]));
    for (const id of report.landed) {
      const sourceId = sourceIdOf.get(id);
      if (sourceId && !landed.has(sourceId)) landed.set(sourceId, id);
    }
  }
  const messageCount = countChatMessages(toInsert);
  if (replacing && messageCount > 0 && report.messages === 0) {
    throw new Error(`none of its ${messageCount} message(s) could be written`);
  }
  return report.messages;
}

/**
 * End the live terminals of a chat an overwrite has replaced; their rows went
 * with the old chat. Never throws.
 */
async function endReplacedChatTerminals(chatId: string): Promise<void> {
  try {
    // Lazy: keeps node-pty out of everything that loads the importer.
    const { ptyManager } = await import('@/lib/terminal/pty-manager');
    ptyManager.disposeChatSessions(chatId);
  } catch (error) {
    moduleLogger.warn('Failed to end the terminal sessions of an overwritten chat', {
      chatId,
      error: getErrorMessage(error),
    });
  }
}

/**
 * A bundle's chat as the row to create, and the extraction cursors it carried
 * (written once the chat exists).
 *
 * - A pre-bug-158 export carries the chat's scenario in `contextSummary` as
 *   well as `scenarioText`; the migration that cleared those rows has long
 *   since run in this instance, so the import is the only thing standing
 *   between a stale bundle and the bug coming back.
 * - A pre-phase-3 bundle carries only the legacy Concierge pair, so the chat's
 *   three-state posture is derived from it here.
 * - The fold passes' cursors travel on the chat under their legacy names
 *   (already remapped to the new message ids when the chat is reminted).
 */
function chatRowToCreate<T extends Partial<ChatMetadata>>(chatData: T) {
  const { chat, cursors } = takeBundleCursors(chatData);
  return { row: withConciergeModeFromLegacy(stripScenarioSeededSummary(chat)), cursors };
}

/**
 * The chat without the transcript rows that hold nothing (a bundle record that
 * lost its body). Each is dropped with a warning, like a message the schema
 * refuses; read as a row it would throw and fail the whole chat.
 */
function withoutEmptyRows<T extends ChatMetadata & { messages: ChatEvent[] }>(chat: T, warnings: string[]): T {
  const messages = chat.messages.filter((row) => Boolean(row) && typeof row === 'object');
  const dropped = chat.messages.length - messages.length;
  if (dropped === 0) return chat;
  warnings.push(`Dropped ${dropped} damaged message(s) in chat "${chat.title}": nothing in the file to import`);
  moduleLogger.warn('Dropped empty transcript rows from an imported chat', { sourceChatId: chat.id, dropped });
  return { ...chat, messages };
}

/**
 * Splits a bundle's chats into those that will replace one already here and
 * the rest. The replacements are imported last, once the document stores and
 * the file library have settled every id a chat's attached rows can name, so
 * that a chat and those rows are replaced in one transaction (#1099).
 *
 * A replaced chat keeps its id, and is still here if its replacement is
 * refused or fails, so its id is mapped now for the phases in between. A chat
 * that cannot be looked up is left to the insert policy, which reports it.
 */
export async function splitReplacedChats<T extends ChatMetadata & { messages: ChatEvent[] }>(
  chats: readonly T[],
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer
): Promise<{ fresh: T[]; replacements: T[] }> {
  if (options.conflictStrategy !== 'overwrite') return { fresh: [...chats], replacements: [] };
  const fresh: T[] = [];
  const replacements: T[] = [];
  for (const chat of chats) {
    try {
      if (!(await repos.chats.findById(chat.id))) {
        fresh.push(chat);
        continue;
      }
      idMaps.chats.set(chat.id, chat.id);
    } catch (error) {
      moduleLogger.warn('Could not look for the chat an import would replace', {
        sourceChatId: chat.id,
        error: getErrorMessage(error),
      });
    }
    replacements.push(chat);
  }
  moduleLogger.debug('Split imported chats by whether they replace one here', {
    fresh: fresh.length,
    replacements: replacements.length,
  });
  return { fresh, replacements };
}

/**
 * Writes the rows attached to a chat (annotations, informs, panes, timelines)
 * while the chat is being created. Runs inside the overwrite's transaction, so
 * it may not wait on real I/O, and a throw puts the replaced chat back. What
 * it returns is run once the chat is in for good.
 */
export type AttachedRowsWriter = (chat: {
  sourceId: string;
  id: string;
  replacing: boolean;
  warnings: string[];
}) => Promise<() => void>;

export async function importChats(
  chats: (ChatMetadata & { messages: ChatEvent[] })[],
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[],
  writeAttachedRows?: AttachedRowsWriter
): Promise<ImportCounts> {
  const tally = new OutcomeTally();
  let messages = 0;

  for (const chat of chats) {
    const { id: _, messages: _msgs, createdAt: _createdAt, updatedAt: _updatedAt, ...chatData } = withoutLegacyOwner(chat);
    const dates = arrivalDates(chat, options);

    // What `create` has to report. It is published only once the chat is in
    // for good: an overwrite can still be rolled back after `create` returns.
    const createWarnings: string[] = [];
    let createdMessages = 0;
    let createdTitle = chat.title;
    let publishAttachedRows: (() => void) | undefined;
    // The transcript version of the chat an overwrite removes.
    let versionFloor: number | undefined;
    let bundledCursors: ReturnType<typeof takeBundleCursors>['cursors'] = {};

    const outcome = await insertUnderPolicy<ChatMetadata>({
      kind: 'chat',
      label: chat.title,
      incomingId: chat.id,
      strategy: options.conflictStrategy,
      preserveIds: options.preserveIds,
      findExisting: () => repos.chats.findById(chat.id),
      // Asked before the overwrite's `remove`, of the row as it will be created,
      // after the legacy conversions. Fresh message ids do not change the
      // answer, so they are not minted here.
      assertCreatable: () => repos.chats.assertCreatable(settleArrivedRoom(chatRowToCreate(chatData).row, 'copy').chat),
      refuseOverwrite: () => transcriptRefusal(chat, idMaps),
      overwrite: {
        // Every write below goes to the main database on its one connection, so
        // the repositories' writes join this transaction. It holds the
        // connection's turn, so a job's claim and its results wait for it. It
        // also waits in the line of the jobs' results, because what is written
        // after a job's results have landed takes no turn.
        // Nothing inside may wait on real I/O (a dynamic import, a file, the
        // network): another request's writes, which take no turn, would then
        // land in the transaction too. That is why the terminals and the
        // cursors wait until after it.
        atomically: (work) => inApplyChain(() => withTransaction(() => work(), 'replace a chat on import')),
        // An overwrite replaces the transcript, so the chat is removed (its
        // messages, annotations, open documents, waiting jobs, informs and
        // timelines with it) and created again under its own id.
        // The new row goes on from the old one's transcript version, or a tab
        // that has the chat open would drop everything it is sent afterwards. A
        // version that cannot be read is not 0: the chat is then not replaced.
        remove: async (existing) => {
          versionFloor = await withStrictRepositoryFailures(() => repos.chats.getTranscriptVersion(existing.id));
          await repos.chats.delete(existing.id, { syncVaults: false, endTerminals: false });
        },
      },
      create: async ({ id, duplicate, replacing }) => {
        const source = withoutEmptyRows(chat, createWarnings);
        // Only a chat created under its source id keeps its message ids. Any
        // other gets fresh message ids too: `chat_messages.id` is global, so
        // the duplicate's original — or an earlier import of the same bundle —
        // already holds them (bug 228).
        const keepsSourceIds = id === chat.id;
        const reminted = keepsSourceIds ? null : remintChatMessageIds(chatData, source.messages);
        const { row, cursors } = chatRowToCreate(
          reminted ? { ...chatData, ...reminted.chatPatch } : chatData
        );
        const titledRow = duplicate ? { ...row, title: `${chatData.title} (imported)` } : row;
        const { chat: settledRow, warning: roomWarning } = settleArrivedRoom(titledRow, 'copy');
        const newChat = await repos.chats.create(
          settledRow,
          { ...(id ? { id } : {}), ...dates }
        );
        if (roomWarning) createWarnings.push(roomWarning);
        createdTitle = newChat.title;
        bundledCursors = cursors;
        // A seed's dates are the moment it was laid down, not its file's.
        createdMessages = await addImportedMessages(
          newChat.id, source, reminted, Boolean(replacing),
          {
            dates: options.dates === 'now' ? { kind: 'now' } : { kind: 'archive', updatedAt: dates.updatedAt },
            rotation: archivedRotationOf(chat),
            versionFloor,
          },
          idMaps, repos, createWarnings
        );
        publishAttachedRows = await writeAttachedRows?.({
          sourceId: chat.id, id: newChat.id, replacing: Boolean(replacing), warnings: createWarnings,
        });
        return newChat;
      },
      idMap: idMaps.chats,
      warnings,
    });
    tally.add(outcome);
    noteWritten(idMaps, outcome);
    if ((outcome.status === 'created' || outcome.status === 'updated') && outcome.id) {
      idMaps.writtenChats.add(chat.id);
      idMaps.writtenChatTitles?.set(chat.id, createdTitle);
      warnings.push(...createWarnings);
      messages += createdMessages;
      publishAttachedRows?.();
      await restoreBundleCursors(outcome.id, bundledCursors);
      if (outcome.status === 'updated') await endReplacedChatTerminals(outcome.id);
    }
  }

  return { ...countsFrom(tally), messages };
}

/**
 * Which of the chats (or projects, or subjects) that `memories` name, and that this import
 * has no row for, are rows of this instance: one read of the id column for the
 * whole file, beneath validation and any store, so a damaged row still counts
 * as here. `null` when the table could not be read. Asks nothing under
 * `preserveIds`, where the ids are kept whatever is here.
 */
async function rowsHere(
  memories: readonly Memory[],
  idOf: (memory: Memory) => string | null | undefined,
  idMap: ReadonlyMap<string, string>,
  options: ImportOptions,
  findExistingIds: (ids: readonly string[]) => Promise<Set<string> | null>
): Promise<Set<string> | null> {
  const asked = new Set<string>();
  if (!options.preserveIds) {
    for (const memory of memories) {
      const id = idOf(memory);
      if (id && !idMap.has(id)) asked.add(id);
    }
  }
  return asked.size === 0 ? new Set() : findExistingIds([...asked]);
}

/**
 * Import memories, remapping every FK through the id maps.
 *
 * Under `skip` and `overwrite` (when `preserveIds` is not set), asks
 * {@link readHeldMemories} once before the first insert which memories each
 * character already holds (by id, else by exact content, summary, mapped
 * source message and event date). Any held memory is skipped untouched (its
 * vector and dates included), while a new one takes its file id when that id is
 * valid and free so a later re-import finds it even after edits. Memories aimed
 * at an archived character here are skipped with one warning per character so
 * they cannot shadow the archive bundle at rehydration. If what is already here
 * cannot be read, no memory of the file is imported. Under `duplicate` nothing
 * is looked up and every memory inserts under a new id; under `preserveIds` the
 * preflight decides what is already here.
 *
 * Deliberately uses the raw repository rather than admission (`admitCandidate`):
 * admission can silently absorb near-duplicates, reinforce an existing row
 * instead of inserting, or lose rows entirely when the embedding provider is
 * down — none of which is acceptable for an import, where the user asked for
 * exactly these rows. An exact match is skipped here, and nothing is merged,
 * reinforced or judged by meaning.
 *
 * Returns the created memory IDs (alongside the counts) so the orchestrator
 * can enqueue targeted re-embedding — imported memories arrive with a NULL
 * embedding by design (see below).
 */
export async function importMemories(
  memories: Memory[],
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[]
): Promise<ImportCounts & { createdIds: Array<{ id: string; characterId: string }> }> {
  let imported = 0;
  let skipped = 0;
  const createdIds: Array<{ id: string; characterId: string }> = [];

  // Under Skip and Overwrite (without `preserveIds`), check archived holders
  // and read what each character already holds once, before the first insert.
  const checkHeld =
    !options.preserveIds &&
    (options.conflictStrategy === 'skip' || options.conflictStrategy === 'overwrite');

  type ResolvedHolder =
    | { id: string; archived: false }
    | { id: string; archived: true; name: string }
    | null;

  // A holder the bundle does not carry resolves to the instance's own row of
  // that id (bug 240). Under `checkHeld`, a holder mapped through
  // `idMaps.characters` is also read raw so an archived character here is seen
  // before any memory is compared or inserted. Each character is read at most
  // once; the promise is cached so a failed read is settled once and never
  // retried for later memories of the same character.
  const localHolders = new Map<string, Promise<ResolvedHolder>>();
  const readHolderRaw = (characterId: string, knownPresent: boolean): Promise<ResolvedHolder> => {
    let pending = localHolders.get(characterId);
    if (!pending) {
      pending = (async (): Promise<ResolvedHolder> => {
        // Raw read: a character whose vault is unreadable still owns its memories.
        const local = await getRepositories().characters.findByIdRaw(characterId);
        if (local?.archivedAt) {
          moduleLogger.debug('Memory names an archived local character; not reviving it', { characterId });
          return { id: local.id, archived: true, name: local.name };
        }
        if (local) return { id: local.id, archived: false };
        return knownPresent ? { id: characterId, archived: false } : null;
      })();
      localHolders.set(characterId, pending);
    }
    return pending;
  };
  const resolveMemoryHolder = (id: string): Promise<ResolvedHolder> => {
    const mapped = idMaps.characters.get(id);
    if (mapped) {
      return checkHeld ? readHolderRaw(mapped, true) : Promise.resolve({ id: mapped, archived: false });
    }
    return readHolderRaw(id, false);
  };

  let held: HeldMemories | null = null;
  const arrivingByIndex = new Map<number, ArrivingMemory>();
  const archivedIndices = new Set<number>();
  const archivedCharacters = new Map<string, string>();

  if (checkHeld) {
    for (let index = 0; index < memories.length; index++) {
      const memory = memories[index];
      let holder: ResolvedHolder;
      try {
        holder = await resolveMemoryHolder(memory.characterId);
      } catch {
        // Settled as a failure in `localHolders`; the write loop reports it for
        // each memory of this character.
        continue;
      }
      if (!holder) continue;
      if (holder.archived) {
        archivedIndices.add(index);
        if (!archivedCharacters.has(holder.id)) {
          archivedCharacters.set(holder.id, holder.name);
        }
        continue;
      }
      arrivingByIndex.set(index, {
        id: memory.id,
        characterId: holder.id,
        content: memory.content,
        summary: memory.summary,
        sourceMessageId: memory.sourceMessageId
          ? remapImportedMessageId(idMaps, memory.chatId, memory.sourceMessageId)
          : null,
        occurredAt: memory.occurredAt ?? null,
      });
    }

    try {
      held = await readHeldMemories([...arrivingByIndex.values()], repos.memories, {
        retiring: options.retiring,
      });
    } catch (error) {
      moduleLogger.warn('Could not check which imported memories are already here', {
        memoryCount: memories.length,
        error: getErrorMessage(error),
      });
      warnings.push("None of the file's memories were imported: could not check which of them are already here.");
      return { imported: 0, skipped: memories.length, createdIds: [] };
    }

    if (archivedIndices.size > 0) {
      for (const name of archivedCharacters.values()) {
        warnings.push(
          `The memories of "${name}" were not imported, because the character is archived. Rehydrate the character, then import the file again.`
        );
      }
      moduleLogger.debug('Left out imported memories for archived characters', {
        skippedMemories: archivedIndices.size,
        archivedCharacters: archivedCharacters.size,
      });
    }
  }

  // Destination ids are settled up front so digest <-> cold-member and related
  // references (`supersededById`, `consolidatedFrom`, `relatedMemoryIds`) can
  // follow their targets even when the target appears later in the bundle.
  // Under Skip and Overwrite (without `preserveIds`), a memory already here
  // maps to the row here, an archived character's memory maps to itself (its
  // archive bundle brings that id back at the wake), and a new one takes its
  // file id when valid and free; under `preserveIds` the source id is kept;
  // under `duplicate` fresh ids are minted.
  const memoryIdMap = new Map<string, string>();
  const heldIndices = new Set<number>();
  if (held) {
    let heldById = 0;
    let heldByText = 0;
    for (let index = 0; index < memories.length; index++) {
      const memory = memories[index];
      if (archivedIndices.has(index)) {
        // Keep the file's id: the archive bundle holds this character's
        // memories under their own ids and will bring them back at the wake,
        // so references to them from other memories stay pointed there.
        memoryIdMap.set(memory.id, memory.id);
        continue;
      }
      const arriving = arrivingByIndex.get(index);
      if (!arriving) {
        memoryIdMap.set(memory.id, randomUUID());
        continue;
      }
      const existingId = findHeldMemory(arriving, held);
      if (existingId) {
        memoryIdMap.set(memory.id, existingId);
        heldIndices.add(index);
        if (existingId === memory.id) heldById++;
        else heldByText++;
      } else {
        memoryIdMap.set(memory.id, idForArriving(memory.id, held));
      }
    }
    moduleLogger.debug('Checked imported memories against what is already here', {
      arrived: memories.length,
      heldById,
      heldByText,
    });
  } else {
    for (const memory of memories) {
      memoryIdMap.set(memory.id, options.preserveIds ? memory.id : randomUUID());
    }
  }
  const remapMemoryRef = (ref: string): string => memoryIdMap.get(ref) ?? ref;

  // Who a memory is about, and the chat and project it came from, resolve by
  // one rule: the row this import wrote (or matched), else, when ids are
  // preserved, the id as it stands, else a row here with that id (an archived
  // character included), else nothing. The file seldom carries the rows
  // themselves: a characters file has no chats, and a woken character's are
  // still here.
  const subjectsHere = await rowsHere(memories, (m) => m.aboutCharacterId, idMaps.characters, options, (ids) => repos.characters.findExistingIds(ids));
  const chatsHere = await rowsHere(memories, (m) => m.chatId, idMaps.chats, options, (ids) => repos.chats.findExistingIds(ids));
  const projectsHere = await rowsHere(memories, (m) => m.projectId, idMaps.projects, options, (ids) => repos.projects.findExistingIds(ids));
  const resolveReference = (
    kind: 'subject' | 'chat' | 'project',
    id: string,
    idMap: ReadonlyMap<string, string>,
    here: ReadonlySet<string> | null
  ): string | null => {
    const mapped = idMap.get(id);
    if (mapped) return mapped;
    if (options.preserveIds) return id;
    // "Could not look" is not "not here": the memory is reported instead of
    // arriving with the reference gone for good.
    if (!here) throw new Error(`could not check whether its ${kind} is here`);
    return here.has(id) ? id : null;
  };

  for (let index = 0; index < memories.length; index++) {
    const memory = memories[index];
    try {
      // Skip-if-present rehydrate (spec §6/F4): the memory is already back —
      // a partial restore being re-run. The surviving row wins.
      if (options.preserveIds && idMaps.preserveIdsSkips.has(memory.id)) {
        skipped++;
        continue;
      }

      // Remap character ID: a character in the bundle, else one this instance
      // already holds (a chats-only export carries its memories but not its
      // cast — bug 240).
      const holder = await resolveMemoryHolder(memory.characterId);
      if (checkHeld && holder?.archived) {
        skipped++;
        continue;
      }
      if (!holder || holder.archived) {
        warnings.push(
          `Memory references non-existent character ${memory.characterId}`
        );
        skipped++;
        continue;
      }
      const newCharacterId = holder.id;

      if (heldIndices.has(index)) {
        skipped++;
        continue;
      }

      // Remap aboutCharacterId if present (Characters Not Personas: who the memory is about)
      let newAboutCharacterId = memory.aboutCharacterId;
      if (memory.aboutCharacterId) {
        newAboutCharacterId = resolveReference('subject', memory.aboutCharacterId, idMaps.characters, subjectsHere);
      }

      // Remap chat ID if present
      let newChatId = memory.chatId;
      if (memory.chatId) {
        newChatId = resolveReference('chat', memory.chatId, idMaps.chats, chatsHere);
      }

      // Remap project ID if present
      let newProjectId = memory.projectId;
      if (memory.projectId) {
        newProjectId = resolveReference('project', memory.projectId, idMaps.projects, projectsHere);
      }

      // Remap tags if present
      let newTags = memory.tags;
      if (memory.tags && memory.tags.length > 0) {
        newTags = memory.tags
          .map((tagId) => idMaps.tags.get(tagId) || tagId)
          .filter((id) => id !== null) as string[];
      }

      // `embedding` is excluded on purpose. A vector is only meaningful
      // against the model that produced it, so a foreign one silently
      // corrupts semantic search whenever the dimensionality happens to
      // match — and the boot repair in lib/startup/repair-text-embeddings.ts
      // would *preserve* a bad vector by converting it to a valid blob rather
      // than discarding it. Import time is the only correct place to drop it.
      // The orchestrator enqueues an EMBEDDING_GENERATE per created row.
      const { id: _, createdAt: _createdAt, updatedAt: _updatedAt, embedding: _embedding, ...memoryData } = memory;
      const newMemoryId = memoryIdMap.get(memory.id) ?? memory.id;
      const createData = options.preserveIds ? { ...memoryData, id: memory.id } : memoryData;
      // Always create under the pre-minted id so consolidation references line up.
      const createOptions = { id: newMemoryId, ...arrivalDates(memory, options) };
      // Consolidation fields: bundles from before tiers lack them and read as
      // hot / null / []; a CONSOLIDATED digest and its cold members keep their
      // links, remapped through the same id map.
      const payload = {
        ...createData,
        relatedMemoryIds: (memory.relatedMemoryIds ?? []).map(remapMemoryRef),
        tier: memory.tier ?? 'hot',
        supersededById: memory.supersededById ? remapMemoryRef(memory.supersededById) : null,
        // The cold-retention clock travels with the link (bug 225).
        supersededAt: memory.supersededById ? (memory.supersededAt ?? null) : null,
        consolidatedFrom: (memory.consolidatedFrom ?? []).map(remapMemoryRef),
        consolidatedAt: memory.consolidatedAt ?? null,
        // A standing fact stays one; older bundles read as false.
        keystone: memory.keystone ?? false,
        characterId: newCharacterId,
        aboutCharacterId: newAboutCharacterId,
        chatId: newChatId,
        projectId: newProjectId,
        tags: newTags,
        // Follows its close when the close was imported under a new id.
        sceneCloseId: memory.sceneCloseId
          ? (idMaps.sceneCloses.get(memory.sceneCloseId) ?? memory.sceneCloseId)
          : memory.sceneCloseId,
        // Follows its message when the chat import reminted message ids.
        sourceMessageId: memory.sourceMessageId
          ? remapImportedMessageId(idMaps, memory.chatId, memory.sourceMessageId)
          : memory.sourceMessageId,
      };
      // The holder's Commonplace files may not be in the bundle: the next start
      // writes the ones that differ. By then the vaults of the bundle are in.
      const created = await whileDigestsChange((owe) => {
        owe(newCharacterId, subjectsOfDigests([payload]));
        return repos.memories.create(payload, createOptions);
      });
      createdIds.push({ id: created.id, characterId: newCharacterId });
      moduleLogger.debug('Imported memory', {
        memoryId: created.id,
        tier: payload.tier,
        source: memory.source,
        datesKept: Boolean(createOptions.createdAt),
        referenceCleared: Boolean(
          (memory.aboutCharacterId && !newAboutCharacterId) || (memory.chatId && !newChatId) || (memory.projectId && !newProjectId)
        ),
      });
      imported++;
    } catch (error) {
      warnings.push(
        `Failed to import memory: ${
          publicErrorMessage(error)
        }`
      );
      moduleLogger.warn('Failed to import memory', {
        memoryId: memory.id,
        error: getErrorMessage(error),
      });
      skipped++;
    }
  }

  return { imported, skipped, createdIds };
}
