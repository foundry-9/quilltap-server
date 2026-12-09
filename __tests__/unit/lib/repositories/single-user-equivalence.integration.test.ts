/**
 * @jest-environment node
 *
 * The single-user equivalence snapshot (refactor-4-17-data-model-leftovers §7,
 * Phase 7).
 *
 * Phases 8–10 of that spec take `userId` out of the data model: the scoped
 * repository layer goes, then the `userId` field, then the parameters. Each is
 * meant to change nothing a user can see. This suite is the proof: it builds a
 * real instance (every migration, all three databases, the real repositories),
 * seeds rows for the single user through the repositories, and records a
 * normalised snapshot of every read the scoped layer and the `userId` methods
 * offer — lists, lookups, `findDefault` per profile kind, the template lists,
 * the plugin-config lookup, the LLM-log listings and statistics, the backup's
 * enumerators, an export stream of every `.qtap` type and a backup's entity
 * counts.
 *
 * Normalised: every UUID becomes `<id:N>` in order of first appearance, every
 * timestamp this suite chose becomes `<ts:N>` in seed order and any other
 * timestamp (one a repository stamped with the clock) `<ts:now>`, `userId`
 * keys are removed, and the app version reads `<version>`. Lists keep the
 * order the code returns them in; that order is part of the behaviour.
 *
 * A change in Phases 8–10 that alters this snapshot is not behaviour-neutral
 * and must say why in its pull request. The snapshot seeds single-user rows
 * only, so the re-home migration (Phase 7) leaves it unchanged as well.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
// The setup file's stand-in lacks functions the profile reads call; the real
// module answers for a provider the (empty) plugin registry does not know.
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
// The periodic checkpoint timers would keep the worker alive; the checks and
// one-off checkpoints are real.
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { newJobRow } from '@/lib/background-jobs/queue-service';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import type { ExportEntityType } from '@/lib/export/types';
import { readOwnedCharacters, readOwnedProjects, readOwnedGroups, readAllLlmLogs } from '@/lib/backup/owned-rows';
import { createBackup } from '@/lib/backup/backup-service';

const U = SINGLE_USER_ID;

/** A fixed id per seeded row, so list order never depends on a random id. */
const fixedId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Seed timestamps, one per row, a minute apart. */
const SEED_TIMES: string[] = [];
function at(n: number): string {
  const ts = new Date(Date.UTC(2026, 10, 1, 9, n)).toISOString();
  if (!SEED_TIMES.includes(ts)) SEED_TIMES.push(ts);
  return ts;
}
const opts = (n: number) => ({ id: fixedId(n), createdAt: at(n), updatedAt: at(n) });

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TS_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
const APP_VERSION: string = require('../../../../package.json').version;

/** The normaliser: ids and timestamps to ordinals, `userId` keys dropped. */
function makeNormaliser() {
  const ids = new Map<string, string>();
  const normaliseString = (s: string): string => {
    let out = s.replace(UUID_RE, (m) => {
      const key = m.toLowerCase();
      if (!ids.has(key)) ids.set(key, `<id:${ids.size + 1}>`);
      return ids.get(key)!;
    });
    out = out.replace(TS_RE, (m) => {
      const canonical = new Date(m).toISOString();
      const seededAt = SEED_TIMES.indexOf(canonical);
      return seededAt >= 0 ? `<ts:${seededAt + 1}>` : '<ts:now>';
    });
    return out.split(APP_VERSION).join('<version>');
  };
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') return normaliseString(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value instanceof Date) return normaliseString(value.toISOString());
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        if (key === 'userId') continue;
        out[normaliseString(key)] = walk(v);
      }
      return out;
    }
    return value;
  };
  return walk;
}

let instance: RealInstance;

/** What the seed made, by role. */
const seeded = {
  characters: [] as string[],
  chat: '',
  memories: [] as string[],
  tags: [] as string[],
  connectionProfiles: [] as string[],
  imageProfile: '',
  embeddingProfile: '',
  apiKey: '',
  file: '',
  project: '',
  group: '',
  llmLogs: [] as string[],
};

async function seed(): Promise<void> {
  const repos = getRepositories();

  // Tags.
  for (const [i, name] of ['Brass Fittings', 'Night Ferry'].entries()) {
    const tag = await repos.tags.create({ userId: U, name, nameLower: name.toLowerCase(), quickHide: i === 1 } as never, opts(10 + i));
    seeded.tags.push(tag.id);
  }

  // An API key and the three profile kinds (a default in each, a second
  // connection profile marked cheap).
  const key = await repos.connections.createApiKey({
    userId: U,
    label: 'Workshop key',
    provider: 'OPENAI',
    key_value: 'sk-test-equivalence-not-a-real-key',
    isActive: true,
  } as never);
  seeded.apiKey = key.id;
  for (const [i, spec] of [
    { name: 'Copperplate', isDefault: true, isCheap: false, modelName: 'gpt-4o' },
    { name: 'Penny Post', isDefault: false, isCheap: true, modelName: 'gpt-4o-mini' },
  ].entries()) {
    const profile = await repos.connections.create({
      userId: U,
      provider: 'OPENAI',
      apiKeyId: key.id,
      baseUrl: null,
      parameters: { temperature: 0.7 },
      allowWebSearch: false,
      tags: i === 0 ? [seeded.tags[0]] : [],
      ...spec,
    } as never, opts(20 + i));
    seeded.connectionProfiles.push(profile.id);
  }
  seeded.imageProfile = (await repos.imageProfiles.create({
    userId: U, name: 'Lantern Slides', provider: 'OPENAI', apiKeyId: key.id, baseUrl: null,
    modelName: 'gpt-image-1', parameters: {}, isDefault: true, tags: [],
  } as never, opts(25))).id;
  seeded.embeddingProfile = (await repos.embeddingProfiles.create({
    userId: U, name: 'Card Catalogue', provider: 'OPENAI', apiKeyId: key.id, baseUrl: null,
    modelName: 'text-embedding-3-small', dimensions: 1536, isDefault: true, tags: [],
  } as never, opts(26))).id;

  // Characters: one the model plays, one the user plays.
  for (const [i, spec] of [
    { name: 'Hester Vane', description: 'A lighthouse keeper with a ledger for every storm.', controlledBy: 'llm' },
    { name: 'Tobias Quill', description: 'A clerk who answers letters nobody sent.', controlledBy: 'user' },
  ].entries()) {
    const character = await repos.characters.create({
      userId: U,
      tags: i === 0 ? [seeded.tags[1]] : [],
      ...spec,
    } as never, opts(30 + i));
    seeded.characters.push(character.id);
  }

  // Memories for the first character.
  for (const [i, content] of ['Keeps the lamp lit past midnight.', 'Distrusts the harbour master.'].entries()) {
    const memory = await repos.memories.create({
      characterId: seeded.characters[0],
      content,
      summary: content,
      keywords: ['lamp', 'harbour'].slice(i, i + 1),
      tags: [],
      importance: 0.4 + i / 10,
      source: 'MANUAL',
    } as never, opts(40 + i));
    seeded.memories.push(memory.id);
  }

  // A project and a group.
  seeded.project = (await repos.projects.create({ name: 'The Tide Tables', description: 'Notes on the coast.' } as never, opts(50))).id;
  seeded.group = (await repos.groups.create({ name: 'The Night Watch', description: 'Who keeps the lamps.' } as never, opts(51))).id;

  // A chat with the first character and two messages.
  const chat = await repos.chats.create({
    userId: U,
    title: 'A Storm off the Point',
    participants: [{
      id: fixedId(61),
      type: 'CHARACTER',
      characterId: seeded.characters[0],
      connectionProfileId: seeded.connectionProfiles[0],
      imageProfileId: null,
      roleplayTemplateId: null,
      selectedSystemPromptId: null,
      displayOrder: 0,
      controlledBy: 'llm',
      isActive: true,
      status: 'active',
      hasHistoryAccess: false,
      joinScenario: null,
      createdAt: at(60),
      updatedAt: at(60),
    }],
    tags: [seeded.tags[0]],
    projectId: seeded.project,
  } as never, opts(60));
  seeded.chat = chat.id;
  for (const [i, spec] of [
    { role: 'USER', content: 'Is the lamp lit?' },
    { role: 'ASSISTANT', content: 'Since dusk, and it will stay lit.', participantId: fixedId(61) },
  ].entries()) {
    await repos.chats.addMessage(chat.id, {
      type: 'message',
      id: fixedId(62 + i),
      attachments: [],
      createdAt: at(62 + i),
      ...spec,
    } as never);
  }

  // A file entry and a folder (the folder table is the file-identity spec's,
  // but its `userId` lookups are read here all the same).
  seeded.file = (await repos.files.create({
    userId: U,
    sha256: 'b'.repeat(64),
    originalFilename: 'chart-of-the-point.png',
    mimeType: 'image/png',
    size: 2048,
    width: 64,
    height: 64,
    linkedTo: [seeded.characters[0]],
    source: 'UPLOADED',
    category: 'IMAGE',
    tags: [],
    projectId: seeded.project,
    folderPath: '/charts/',
    storageKey: `files/${fixedId(70)}.png`,
  } as never, opts(70))).id;
  await repos.folders.ensureByPath({ userId: U, path: '/charts/', name: 'charts', parentFolderId: null, projectId: seeded.project } as never);

  // Templates the user made.
  await repos.roleplayTemplates.create({
    userId: U, name: 'Harbour Ballad', description: 'Sung, not said.', systemPrompt: 'Answer in verse.',
    isBuiltIn: false, tags: [], delimiters: [], renderingPatterns: [], dialogueDetection: null, narrationDelimiters: '*',
  } as never, opts(80));
  await repos.promptTemplates.create({
    userId: U, name: 'Logbook Voice', content: 'Write as a ship\'s log.', description: 'Terse entries.',
    isBuiltIn: false, category: null, modelHint: null, tags: [],
  } as never, opts(81));

  // A plugin config, a queued job, an embedding status row and a TF-IDF vocabulary.
  await repos.pluginConfigs.upsertForUserPlugin(U, 'qtap-plugin-tide-tables', { units: 'fathoms' }, true);
  await repos.backgroundJobs.create(
    newJobRow(U, 'MEMORY_MAINTENANCE' as never, { characterId: seeded.characters[0] }, { scheduledAt: new Date(at(90)) }),
    opts(90),
  );
  await repos.embeddingStatus.markAsEmbedded('MEMORY' as never, seeded.memories[0], seeded.embeddingProfile, U);
  await repos.tfidfVocabularies.create({
    profileId: seeded.embeddingProfile, userId: U, vocabulary: '[["lamp",0],["harbour",1]]', idf: '[1.2,0.8]',
    avgDocLength: 5, vocabularySize: 2, includeBigrams: true, fittedAt: at(91),
  } as never, opts(91));

  // LLM logs: a chat turn with usage and cache figures, and a standalone call.
  for (const [i, spec] of [
    {
      type: 'CHAT_MESSAGE', chatId: chat.id, messageId: fixedId(63), characterId: seeded.characters[0],
      connectionProfileId: seeded.connectionProfiles[0], modelName: 'gpt-4o',
      usage: { promptTokens: 120, completionTokens: 30, totalTokens: 150 },
      cacheUsage: { cacheCreationInputTokens: 0, cacheReadInputTokens: 64 }, durationMs: 900,
    },
    {
      type: 'TITLE_GENERATION', chatId: null, messageId: null, characterId: null,
      connectionProfileId: seeded.connectionProfiles[1], modelName: 'gpt-4o-mini',
      usage: { promptTokens: 40, completionTokens: 8, totalTokens: 48 }, cacheUsage: null, durationMs: 300,
    },
  ].entries()) {
    const log = await repos.llmLogs.create({
      userId: U,
      provider: 'OPENAI',
      request: { messageCount: 1, messages: [{ role: 'user', content: 'Is the lamp lit?', contentLength: 16, hasAttachments: false }], toolCount: 0 },
      response: { content: 'Since dusk.', contentLength: 11 },
      ...spec,
    } as never, opts(100 + i));
    seeded.llmLogs.push(log.id);
  }
}

/** Every `userId` read the repositories and the scoped layer offer. */
async function readEverything(): Promise<Record<string, unknown>> {
  const repos = getRepositories();
  // The retired scoped container's reads, made as the code makes them now
  // (Phase 8): its owner-filtered `findAll()` is `findByUserId(U)`, its other
  // reads are the base methods it called. Labels keep their `scoped.` names
  // so the snapshot is compared line for line.
  const scoped = getRepositories();
  const out: Record<string, unknown> = {};
  const record = async (label: string, read: () => Promise<unknown> | unknown) => {
    out[label] = await read();
  };

  // --- The scoped layer.
  await record('scoped.characters.findAll', () => scoped.characters.findByUserId(U));
  for (const [i, id] of seeded.characters.entries()) await record(`scoped.characters.findById[${i}]`, () => scoped.characters.findById(id));
  await record('scoped.chats.findAll', () => scoped.chats.findByUserId(U));
  await record('scoped.chats.findById', () => scoped.chats.findById(seeded.chat));
  await record('scoped.chats.findByCharacterId', () => scoped.chats.findByCharacterId(seeded.characters[0]));
  await record('scoped.chats.getMessages', () => scoped.chats.getMessages(seeded.chat));
  await record('scoped.tags.findAll', () => scoped.tags.findByUserId(U));
  for (const [i, id] of seeded.tags.entries()) await record(`scoped.tags.findById[${i}]`, () => scoped.tags.findById(id));
  await record('scoped.connections.findAll', () => scoped.connections.findByUserId(U));
  await record('scoped.connections.findDefault', () => scoped.connections.findDefault(U));
  await record('scoped.connections.getAllApiKeys', () => scoped.connections.getApiKeysByUserId(U));
  await record('scoped.connections.findApiKeyById', () => scoped.connections.findApiKeyByIdAndUserId(seeded.apiKey, U));
  await record('scoped.imageProfiles.findAll', () => scoped.imageProfiles.findByUserId(U));
  await record('scoped.imageProfiles.findById', () => scoped.imageProfiles.findById(seeded.imageProfile));
  await record('scoped.embeddingProfiles.findAll', () => scoped.embeddingProfiles.findByUserId(U));
  await record('scoped.embeddingProfiles.findById', () => scoped.embeddingProfiles.findById(seeded.embeddingProfile));
  await record('scoped.memories.findByCharacterId', () => scoped.memories.findByCharacterId(seeded.characters[0]));
  for (const [i, id] of seeded.memories.entries()) await record(`scoped.memories.findById[${i}]`, () => scoped.memories.findById(id));
  await record('scoped.files.findAll', () => scoped.files.findByUserId(U));
  await record('scoped.files.findById', () => scoped.files.findById(seeded.file));
  await record('scoped.projects.findAll', () => scoped.projects.findAll());
  await record('scoped.groups.findAll', () => scoped.groups.findAll());
  await record('scoped.llmLogs.findAll', () => scoped.llmLogs.findByUserId(U));
  for (const [i, id] of seeded.llmLogs.entries()) await record(`scoped.llmLogs.findById[${i}]`, () => scoped.llmLogs.findById(id));
  await record('scoped.llmLogs.countByUserId', () => scoped.llmLogs.countByUserId(U));
  await record('scoped.llmLogs.getTotalTokenUsage', () => scoped.llmLogs.getTotalTokenUsage(U));
  await record('scoped.llmLogs.hasProfileAttributionColumns', () => scoped.llmLogs.hasProfileAttributionColumns());
  await record('scoped.llmLogs.getStatsByType', () => scoped.llmLogs.getStatsByType(U));
  for (const groupBy of ['connectionProfileId', 'imageProfileId', 'providerModel'] as const) {
    await record(`scoped.llmLogs.getStatsByProfile(${groupBy})`, () => scoped.llmLogs.getStatsByProfile(U, groupBy, {}));
    await record(`scoped.llmLogs.getMedianDurationByProfile(${groupBy})`, () => scoped.llmLogs.getMedianDurationByProfile(U, groupBy));
  }
  await record('scoped.llmLogs.getStatsByProfile(connectionProfileId, CHAT_MESSAGE)', () =>
    scoped.llmLogs.getStatsByProfile(U, 'connectionProfileId', { type: 'CHAT_MESSAGE' }));
  for (const groupBy of ['provider', 'connectionProfileId'] as const) {
    await record(`scoped.llmLogs.getCacheStats(${groupBy})`, () => scoped.llmLogs.getCacheStats(U, groupBy));
  }

  // --- The `userId` methods on the repositories.
  await record('characters.findByUserId', () => repos.characters.findByUserId(U));
  await record('characters.findUserControlled', () => repos.characters.findUserControlled(U));
  await record('chats.findByUserId', () => repos.chats.findByUserId(U));
  await record('chats.findByUserIdOrThrow', () => repos.chats.findByUserIdOrThrow(U));
  await record('tags.findByUserId', () => repos.tags.findByUserId(U));
  await record('tags.findByName', () => repos.tags.findByName(U, 'night ferry'));
  await record('connections.findByUserId', () => repos.connections.findByUserId(U));
  await record('connections.findDefault', () => repos.connections.findDefault(U));
  await record('connections.getApiKeysByUserId', () => repos.connections.getApiKeysByUserId(U));
  await record('connections.findApiKeyByIdAndUserId', () => repos.connections.findApiKeyByIdAndUserId(seeded.apiKey, U));
  await record('imageProfiles.findByUserId', () => repos.imageProfiles.findByUserId(U));
  await record('imageProfiles.findDefault', () => repos.imageProfiles.findDefault(U));
  await record('imageProfiles.findByName', () => repos.imageProfiles.findByName(U, 'Lantern Slides'));
  await record('embeddingProfiles.findByUserId', () => repos.embeddingProfiles.findByUserId(U));
  await record('embeddingProfiles.findDefault', () => repos.embeddingProfiles.findDefault(U));
  await record('embeddingProfiles.findByName', () => repos.embeddingProfiles.findByName(U, 'Card Catalogue'));
  await record('files.findByUserId', () => repos.files.findByUserId(U));
  await record('files.findByProjectId', () => repos.files.findByProjectId(U, seeded.project));
  await record('files.findByFilenameInProject', () =>
    repos.files.findByFilenameInProject(U, seeded.project, 'chart-of-the-point.png'));
  await record('files.findByFilenameInScope', () =>
    repos.files.findByFilenameInScope(U, seeded.project, '/charts/', 'chart-of-the-point.png'));
  await record('folders.findByUserId', () => repos.folders.findByUserId(U));
  await record('folders.findByPath', () => repos.folders.findByPath(U, '/charts/', seeded.project));
  await record('roleplayTemplates.findByUserId', () => repos.roleplayTemplates.findByUserId(U));
  await record('roleplayTemplates.findAllForUser', () => repos.roleplayTemplates.findAllForUser(U));
  await record('roleplayTemplates.findByName', () => repos.roleplayTemplates.findByName(U, 'Harbour Ballad'));
  await record('promptTemplates.findByUserId', () => repos.promptTemplates.findByUserId(U));
  await record('promptTemplates.findAllForUser', () => repos.promptTemplates.findAllForUser(U));
  await record('promptTemplates.findByName', () => repos.promptTemplates.findByName(U, 'Logbook Voice'));
  await record('pluginConfigs.findByUserId', () => repos.pluginConfigs.findByUserId(U));
  await record('pluginConfigs.findByUserAndPlugin', () => repos.pluginConfigs.findByUserAndPlugin(U, 'qtap-plugin-tide-tables'));
  await record('backgroundJobs.findByUserId', () => repos.backgroundJobs.findByUserId(U));
  await record('backgroundJobs.countRetryableFailed', () => repos.backgroundJobs.countRetryableFailed(U));
  await record('backgroundJobs.countByTypes', () =>
    repos.backgroundJobs.countByTypes(U, ['MEMORY_MAINTENANCE' as never], ['PENDING']));
  await record('backgroundJobs.findAbsorbers', () =>
    repos.backgroundJobs.findAbsorbers('MEMORY_MAINTENANCE' as never, ['PENDING'], { userId: U }));
  await record('backgroundJobs.getStats', () => repos.backgroundJobs.getStats(U));
  await record('backgroundJobs.getActiveCountsByKind', () => repos.backgroundJobs.getActiveCountsByKind(U));
  await record('backgroundJobs.getActiveCountsByType', () => repos.backgroundJobs.getActiveCountsByType(U));
  await record('embeddingStatus.findAll', () => repos.embeddingStatus.findAll());
  await record('tfidfVocabularies.findAll', () => repos.tfidfVocabularies.findAll());
  await record('llmLogs.findByUserId', () => repos.llmLogs.findByUserId(U));
  await record('llmLogs.findStandalone', () => repos.llmLogs.findStandalone(U));
  await record('llmLogs.findByType', () => repos.llmLogs.findByType(U, 'CHAT_MESSAGE'));
  await record('llmLogs.findRecent', () => repos.llmLogs.findRecent(U));
  for (const scope of [
    { kind: 'recent' },
    { kind: 'standalone' },
    { kind: 'type', type: 'TITLE_GENERATION' },
    { kind: 'chat', chatId: seeded.chat },
    { kind: 'character', characterId: seeded.characters[0] },
  ] as const) {
    await record(`llmLogs.findPage(${scope.kind})`, () => repos.llmLogs.findPage(U, scope, 10));
    await record(`llmLogs.countByScope(${scope.kind})`, () => repos.llmLogs.countByScope(U, scope));
  }
  await record('llmLogs.countByUserId', () => repos.llmLogs.countByUserId(U));
  await record('llmLogs.getTotalTokenUsage', () => repos.llmLogs.getTotalTokenUsage(U));
  await record('llmLogs.getAutonomousTokenUsageSince', () => repos.llmLogs.getAutonomousTokenUsageSince(U, at(0)));
  await record('llmLogs.getStatsByType', () => repos.llmLogs.getStatsByType(U));

  // --- The backup's enumerators.
  await record('owned-rows.readOwnedCharacters', () => readOwnedCharacters(U));
  await record('owned-rows.readOwnedProjects', () => readOwnedProjects(U, { strict: true }));
  await record('owned-rows.readOwnedGroups', () => readOwnedGroups(U, { strict: true }));
  await record('owned-rows.readAllLlmLogs', () => readAllLlmLogs(U));

  return out;
}

const EXPORT_TYPES: ExportEntityType[] = [
  'characters',
  'chats',
  'roleplay-templates',
  'prompt-templates',
  'connection-profiles',
  'image-profiles',
  'embedding-profiles',
  'tags',
  'projects',
  'groups',
  'document-stores',
  'files',
  'provider-models',
  'plugin-configs',
  'instance-settings',
];

/** Every record of an "all" export of every type, memories included. */
async function exportEverything(): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const type of EXPORT_TYPES) {
    const records: unknown[] = [];
    for await (const record of streamExportRecords(U, { type, scope: 'all', includeMemories: true })) {
      records.push(record);
    }
    out[type] = records;
  }
  return out;
}

beforeAll(async () => {
  instance = await startRealInstance('qt-single-user-equivalence');
  await seed();
}, 60_000);

afterAll(async () => {
  await instance?.stop();
});

describe('single-user equivalence', () => {
  it('every userId read and scoped read answers as recorded', async () => {
    const normalise = makeNormaliser();
    expect(normalise(await readEverything())).toMatchSnapshot();
  });

  it('an export of every type streams the records recorded', async () => {
    const normalise = makeNormaliser();
    expect(normalise(await exportEverything())).toMatchSnapshot();
  });

  it('a backup counts the entities recorded', async () => {
    const { zipPath, manifest } = await createBackup(U);
    fs.rmSync(zipPath, { force: true });
    const normalise = makeNormaliser();
    expect(normalise(manifest.counts)).toMatchSnapshot();
  });
});
