/**
 * Background-job type → realtime topics
 *
 * A completed job is the moment a lot of server state stops being what the
 * open tabs think it is. The dispatcher knows the job's type and payload the
 * instant its write batch commits, which makes that one place a better
 * publisher than a dozen scattered handlers — and the handlers run in the
 * forked child, where publishing is a no-op anyway.
 *
 * This table is deliberately partial. A job type absent from it still moves
 * the `jobs` topic (the queue itself changed); it just has no *entity* worth
 * announcing, or its entity is covered by the write-batch mapping in
 * `job-dispatcher`'s `dispatchInvalidations`.
 *
 * @module lib/realtime/job-topics
 */

import type { RealtimeTopic } from '@/lib/schemas/realtime.types';

export interface TopicHint {
  topic: RealtimeTopic;
  id?: string;
}

function str(payload: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = payload?.[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * The entity topics a finished job of `jobType` should announce.
 *
 * @param jobType The background-job type, or undefined when the dispatcher
 *   never saw the row (a result arriving for a job it no longer tracks).
 * @param payload The job's payload, read for the ids to scope hints to.
 */
export function topicsForCompletedJob(
  jobType: string | undefined,
  payload?: Record<string, unknown>,
): TopicHint[] {
  switch (jobType) {
    case 'AUTONOMOUS_ROOM_TURN':
    case 'AUTONOMOUS_ROOM_SCHEDULE_TICK':
      // Budgets consumed, run state possibly ended — the toolbar's room badges
      // read all of it.
      return [{ topic: 'autonomousRooms' }, { topic: 'chats', id: str(payload, 'chatId') }];

    case 'STORY_BACKGROUND_GENERATION': {
      // Either a chat or a project owns the background; the payload says which.
      const chatId = str(payload, 'chatId');
      if (chatId) return [{ topic: 'chats', id: chatId }];
      const projectId = str(payload, 'projectId');
      if (projectId) return [{ topic: 'projects', id: projectId }];
      return [];
    }

    case 'CHARACTER_AVATAR_GENERATION':
      return [
        { topic: 'chats', id: str(payload, 'chatId') },
        { topic: 'characters', id: str(payload, 'characterId') },
      ];

    case 'CHARACTER_HEADSHOULDERS_BACKFILL':
      return [{ topic: 'characters', id: str(payload, 'characterId') }];

    case 'WARDROBE_ITEM_IMAGE_GENERATION':
      // The picture lands in the owner's vault and its pointer in the item's
      // frontmatter; the character's wardrobe views watch both.
      return [{ topic: 'characters', id: str(payload, 'characterId') }, { topic: 'mountPoints' }];

    case 'TITLE_UPDATE':
    case 'CONTEXT_SUMMARY':
    case 'CHAT_DANGER_CLASSIFICATION':
    case 'SCENE_STATE_TRACKING':
    case 'WARDROBE_OUTFIT_ANNOUNCEMENT':
      return [{ topic: 'chats', id: str(payload, 'chatId') }];

    case 'MEMORY_EXTRACTION':
    case 'CARINA_MEMORY_EXTRACTION':
    case 'ESTABLISHED_FACT_MEMORIES':
    case 'DISGUISE_REVEAL_MEMORIES':
    case 'MEMORY_REGENERATE_CHAT':
      // Every one of these carries `chatId` on its payload, which is what the
      // Salon sidebar's count is scoped by.
      return [{ topic: 'memories', id: str(payload, 'chatId') }];

    case 'MEMORY_MAINTENANCE':
      // Character-scoped: folds, digests, demotions and retirements reach
      // across every chat that character was in, so the hint is
      // collection-wide by necessity. The Commonplace/ mirror files land in the
      // character's vault, which the Scriptorium watches.
      return [{ topic: 'memories' }, { topic: 'mountPoints' }];

    case 'HISTORY_SWEEP':
      // An entry lands in the owner's store; the history card shows the filing.
      return [{ topic: 'histories' }, { topic: 'mountPoints' }];

    case 'CONVERSATION_RENDER':
      // A rendered conversation lands in a document store; the Scriptorium and
      // the character conversations tab both watch that.
      return [{ topic: 'mountPoints' }, { topic: 'chats', id: str(payload, 'chatId') }];

    default:
      return [];
  }
}

/**
 * Repository namespace → the realtime topic its rows belong to.
 *
 * Keyed on the part of a buffered write's `method` before the first dot, which
 * is precise in a way that probing argument shapes is not: `chats.update` is a
 * chat write no matter what its arguments look like. Namespaces absent from
 * this table have no client-visible topic yet and are simply skipped.
 */
const REPOSITORY_TOPICS: Record<string, RealtimeTopic> = {
  characters: 'characters',
  chats: 'chats',
  projects: 'projects',
  docMountPoints: 'mountPoints',
  docMountFiles: 'mountPoints',
  docMountFileLinks: 'mountPoints',
  docMountFolders: 'mountPoints',
  docMountDocuments: 'mountPoints',
  histories: 'histories',
  historyFilings: 'histories',
  historySweepCursors: 'histories',
};

/**
 * The namespaces whose rows live *inside* a store. Their positional first
 * argument — `docMountFileLinks.deleteWithGC(linkId)`, `moveLink(linkId, dest)`,
 * `docMountFolders.delete(folderId)` — is the row's own id, and so is an
 * object's `id`; a `mountPoints` hint carrying either names no store and
 * refreshes nothing. Only an object's `mountPointId` scopes these, and every
 * other shape announces the bare topic. A move's destination store is not read
 * either: the store the row left changed too.
 */
const STORE_CONTENT_NAMESPACES: ReadonlySet<string> = new Set([
  'docMountFiles',
  'docMountFileLinks',
  'docMountFolders',
  'docMountDocuments',
]);

/**
 * Which argument on a write carries the id the topic is scoped by. A write
 * whose first argument is the id string (`chats.update(chatId, patch)`) is the
 * common shape; object-shaped payloads name it instead.
 */
const TOPIC_ID_FIELDS: Record<RealtimeTopic, readonly string[]> = {
  // Whole-instance writes never run in the job child.
  all: [],
  characters: ['characterId', 'id'],
  chats: ['chatId', 'id'],
  // Published by the turn-control registry, which holds the parent's runs.
  chatRuns: [],
  // Published by `ChatDocumentsRepository` itself when the parent applies the write.
  chatDocuments: [],
  // Published by `ChatsRepository` itself when the parent applies the write.
  chatLists: [],
  projects: ['projectId', 'id'],
  mountPoints: ['mountPointId', 'id'],
  autonomousRooms: [],
  jobs: [],
  // Deliberately empty, and `memories` is deliberately absent from
  // REPOSITORY_TOPICS: a memories hint is scoped by *chat* id, while
  // `firstIdArg` would hand back `memories.updateForCharacter(characterId, …)`'s
  // positional character id. Every chat-scoped subscriber would then filter that hint out —
  // coverage that reaches nobody, which is worse than none.
  memories: [],
  // Collection-wide: an Inventory file write is announced as the bare topic
  // (see INVENTORY_PATH_PATTERN below).
  inventory: [],
  // Collection-wide likewise (see ATLAS_PATH_PATTERN below).
  atlas: [],
  // Collection-wide likewise (see DISGUISES_PATH_PATTERN below).
  disguises: [],
  // Collection-wide likewise (see WARDROBE_PATH_PATTERN below).
  wardrobe: [],
  // Storyteller rounds never run in the job child; the round service
  // publishes them from the parent.
  storytellerRounds: [],
  // Holds never open in the job child (autonomous runs go ahead as rolled);
  // the registry publishes from the parent.
  customToolInterventions: [],
  // A tool loop in the job child reports over its own IPC message
  // (`ChildAgentRunMessage`), never through a buffered write; the registry
  // publishes from the parent.
  agentRuns: [],
  // Themes are installed and hot-loaded in the parent only
  // (`lib/themes/hot-load.ts`).
  themes: [],
  // Collection-wide: the history cards re-read their own owner's history.
  histories: [],
  // Written by the parent only; their writers publish (`lib/instance-settings/`,
  // `TextReplacementRulesRepository`).
  settings: [],
  // Collection-wide: `DefaultableProfileRepository` itself publishes when the
  // parent applies the write.
  profiles: [],
  // Published by `ConnectionProfilesRepository` itself, which no job writes a key through.
  apiKeys: [],
};

/**
 * The topics a document-store write implies beside `mountPoints` when it names
 * a path under one of a tier's item folders, read from anywhere in its
 * arguments:
 *
 *   - `Inventory/` — an object file a job child's `inventory_*` call or
 *     Pascal pick-up wrote;
 *   - `Atlas/` — an entry a job child's document write touched (an opaque
 *     character's own `doc_*` tools cannot reach it, but a Document-Mode edit
 *     relayed through a job can);
 *   - `Disguises/` — a disguise file (no character tool can reach the folder,
 *     but an operator's Document-Mode edit relayed through a job can);
 *   - `Wardrobe/` — an item or folder a job child's `wardrobe_*` call or
 *     Pascal effect wrote. A buffered `wardrobe.*` repository write implies
 *     it too (the replayed call writes the store itself).
 *
 * In the order the hints are emitted.
 */
const FOLDER_TOPICS: ReadonlyArray<{ topic: RealtimeTopic; path: RegExp; methodPrefix?: string }> = [
  { topic: 'inventory', path: /(^|[\\/"])Inventory\// },
  { topic: 'atlas', path: /(^|[\\/"])Atlas\// },
  { topic: 'disguises', path: /(^|[\\/"])Disguises\// },
  { topic: 'wardrobe', path: /(^|[\\/"])Wardrobe\//, methodPrefix: 'wardrobe.' },
];

/**
 * The folder topics (see {@link FOLDER_TOPICS}) `write` implies that are not
 * in `seen` yet. A write's arguments — which can hold a whole document or an
 * image buffer — are serialised at most once, and only for a document-store
 * write that still has a folder topic left to find; arguments that cannot be
 * serialised match no path.
 */
function folderTopicsForWrite(
  write: { method: string; args?: readonly unknown[] },
  seen: ReadonlySet<string>,
): RealtimeTopic[] {
  const found: RealtimeTopic[] = [];
  const isDocMount = write.method.startsWith('docMount');
  let serialized: string | null | undefined;
  for (const rule of FOLDER_TOPICS) {
    if (seen.has(rule.topic)) continue;
    if (rule.methodPrefix && write.method.startsWith(rule.methodPrefix)) {
      found.push(rule.topic);
      continue;
    }
    if (!isDocMount) continue;
    if (serialized === undefined) {
      try {
        serialized = JSON.stringify(write.args ?? []);
      } catch {
        serialized = null;
      }
    }
    if (serialized !== null && rule.path.test(serialized)) {
      found.push(rule.topic);
    }
  }
  return found;
}

/**
 * Read an entity id off a repository call's first argument. Handles the two
 * shapes a write takes: the id as the first positional arg
 * (`chats.update(chatId, patch)`), or an object payload naming it in one of
 * `fields`.
 */
export function firstIdArg(args: readonly unknown[] | undefined, ...fields: string[]): string | undefined {
  const first = args?.[0];
  if (typeof first === 'string' && first.length > 0) return first;
  if (first && typeof first === 'object') {
    const obj = first as Record<string, unknown>;
    for (const field of fields) {
      const value = obj[field];
      if (typeof value === 'string' && value.length > 0) return value;
    }
  }
  return undefined;
}

function extractTopicId(
  namespace: string,
  topic: RealtimeTopic,
  args: readonly unknown[] | undefined,
): string | undefined {
  if (STORE_CONTENT_NAMESPACES.has(namespace)) {
    return typeof args?.[0] === 'string' ? undefined : firstIdArg(args, 'mountPointId');
  }
  return firstIdArg(args, ...TOPIC_ID_FIELDS[topic]);
}

/**
 * Entity hints for a committed write batch, deduplicated.
 *
 * Called from the dispatcher's post-commit `dispatchInvalidations`, which is
 * the one place in the codebase that sees *every* background-job write after
 * it has actually landed. One hook there covers every job handler that will
 * ever be written.
 *
 * A write whose id can't be read still yields a collection-wide hint for its
 * topic — coarser than ideal, never wrong.
 */
export function topicsForWriteBatch(
  writes: readonly { method: string; args?: readonly unknown[] }[],
): TopicHint[] {
  const seen = new Set<string>();
  const hints: TopicHint[] = [];

  for (const write of writes) {
    for (const topic of folderTopicsForWrite(write, seen)) {
      seen.add(topic);
      hints.push({ topic });
    }
    const namespace = write.method.split('.')[0];
    const topic = REPOSITORY_TOPICS[namespace];
    if (!topic) continue;

    const id = extractTopicId(namespace, topic, write.args);
    const key = id ? `${topic}:${id}` : topic;
    if (seen.has(key)) continue;
    seen.add(key);
    hints.push(id ? { topic, id } : { topic });
  }

  return hints;
}
