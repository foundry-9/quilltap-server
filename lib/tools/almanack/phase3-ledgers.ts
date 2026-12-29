/**
 * The Almanack — Phase 3, "Auditing the ledgers".
 *
 * The main database: the census of every collection, the shape of the chats,
 * the state of the autonomous rooms, the Commonplace Book's contents, every
 * feature dial, the job queue, the embedding pipeline, the terminal and the
 * legacy file ledger.
 *
 * Everything here is a SQL roll-up. The old collector hydrated whole entities
 * to count them — one query per character for memory counts alone — which is
 * what made a report on a large instance take minutes.
 *
 * @module lib/tools/almanack/phase3-ledgers
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { readOr } from '@/lib/database/repositories/read-or';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import {
  getMaxConcurrentJobs,
  getMemoryExtractionLimits,
  getMemoryRecallSettings,
  getMemoryMaintenanceSettings,
  getMemoryConsolidationSettings,
  getMemoryExtractionModeSettings,
  getBrahmaConsoleSettings,
  getCalliopeSettings,
  getCharacterGenerationSettings,
  getCharacterLogSettings,
  getChatParallelCallsSettings,
  getHistorySettings,
  getTabooSettings,
  getWebSearchSettings,
  getLastMaintenanceSweepAt,
  getInstanceSettings,
  type InstanceSettingKey,
} from '@/lib/instance-settings';
import {
  AutonomousRoomSettingsSchema,
  BrahmaConsoleSettingsSchema,
  CalliopeSettingsSchema,
  CharacterGenerationSettingsSchema,
  CharacterLogSettingsSchema,
  ChatParallelCallsSettingsSchema,
  DEFAULT_BRAHMA_MAX_AGENT_TURNS,
  DEFAULT_CALLIOPE_MAX_AGENT_TURNS,
  HistorySettingsSchema,
  MemoryConsolidationSettingsSchema,
  MemoryExtractionLimitsSchema,
  MemoryExtractionModeSettingsSchema,
  MemoryMaintenanceSettingsSchema,
  MemoryRecallSettingsSchema,
  TabooSettingsSchema,
  WebSearchSettingsSchema,
} from '@/lib/schemas/settings.types';
import { resolveStaleChatDays, retentionCutoff } from '@/lib/background-jobs/maintenance/retention-constants';
import { isStale } from '@/lib/background-jobs/maintenance/collapse-stale-chat-assets';
import { getErrorMessage } from '@/lib/error-utils';
import { readConciergeSettings } from '@/lib/concierge/resolver';
import { EMBEDDING_WIDTH_SQL, mainCount, mainRow, mainRows, mainRowsOrFail, mountRows, num } from './db';
import type {
  AutonomousRoomInfo,
  BackgroundJobInfo,
  CharacterBreakdownInfo,
  ChatBreakdownInfo,
  ChatStatsInfo,
  EmbeddingPipelineInfo,
  EnhancedDatabaseStats,
  FeatureConfigInfo,
  FolderStats,
  HistoryRecordsInfo,
  InstanceSettingsInfo,
  MemoryBreakdownInfo,
  SalonRecordsInfo,
  StorageStats,
  TerminalInfo,
} from './types';
import { MEMORY_SETTING_DEFAULTS } from '@/lib/memory/settings-defaults';

const moduleLogger = logger.child({ module: 'almanack:ledgers' });

/** `COUNT(*)` for a table, 0 when the table is missing or the query fails. */
function countRows(table: string, where = '', params: unknown[] = []): Promise<number> {
  return mainCount(`SELECT COUNT(*) AS n FROM "${table}" ${where}`, params, `ledgers.count:${table}`);
}

// ---------------------------------------------------------------------------
// Empty shapes — what each collector's section reads as when it fails.
// ---------------------------------------------------------------------------

/** The census with nothing counted. */
export function emptyDatabaseStats(): EnhancedDatabaseStats {
  return {
    characters: 0,
    favoriteCharacters: 0,
    chats: 0,
    memories: 0,
    tags: 0,
    projects: 0,
    groups: 0,
    connectionProfiles: {
      total: 0,
      webSearchEnabled: 0,
      toolUseEnabled: 0,
      dangerousCompatible: 0,
      cheap: 0,
      withFallback: 0,
      courier: 0,
    },
    imageProfiles: 0,
    embeddingProfiles: 0,
    promptTemplates: { total: 0, builtIn: 0, custom: 0 },
    roleplayTemplates: { total: 0, builtIn: 0, custom: 0 },
  };
}

/** Chat totals with nothing tallied. */
export function emptyChatStats(): ChatStatsInfo {
  return {
    totalEstimatedCostUSD: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalMessages: 0,
    totalCacheReadTokens: 0,
    totalCacheWriteTokens: 0,
    agentModeChats: 0,
    dangerousChats: 0,
  };
}

/** The shape of the chats, with no chats. */
export function emptyChatBreakdown(): ChatBreakdownInfo {
  return {
    byType: [],
    participantHistogram: [],
    pausedChats: 0,
    documentModeChats: 0,
    chatDocumentRows: 0,
    multiDocumentChats: 0,
    chatsWithEquippedOutfit: 0,
    pendingOutfitNotificationChats: 0,
    narrativeTimelineChats: 0,
    chatsWithNonEmptyState: 0,
    byConciergeMode: [],
    conciergeSwitchedChats: 0,
    byTurnMode: [],
    inProjects: 0,
    withScenario: 0,
    withEquippedInventory: 0,
    impersonatingChats: 0,
    withDisabledTools: 0,
    crossVaultReadChats: 0,
  };
}

/** The Salon's side tables, all empty. */
export function emptySalonRecords(): SalonRecordsInfo {
  return {
    storytellerRounds: { total: 0, open: 0 },
    informs: { total: 0, pending: 0, permanent: 0 },
    annotations: 0,
    outfitHistoryEntries: 0,
    wearLedger: { rows: 0, totalWears: 0 },
    avatarTimelineEntries: 0,
    disguiseTimeline: { entries: 0, chats: 0 },
    heldMail: 0,
    extractionCursors: 0,
  };
}

/** No histories kept and no scenes closed. */
export function emptyHistoryRecords(): HistoryRecordsInfo {
  return {
    histories: { total: 0, byOwnerKind: [], sweepEnabled: 0, lastSweptAt: null },
    entries: { total: 0, fromSweeps: 0, fromCloses: 0, unreviewed: 0, discarded: 0 },
    standingProposals: { total: 0, pending: 0 },
    sweepCursors: 0,
    sceneCloses: { filed: 0, dismissed: 0, chats: 0 },
    memoriesFromSceneCloses: 0,
  };
}

/** No autonomous rooms at all. */
export function emptyAutonomousRooms(): AutonomousRoomInfo {
  return {
    total: 0,
    byRunState: [],
    scheduled: 0,
    overdue: 0,
    withTurnBudget: 0,
    withTokenBudget: 0,
    withWallClockBudget: 0,
    withSpendCap: 0,
    destructiveToolsAllowed: 0,
    byVisibility: [],
  };
}

/** What {@link collectMemoryBreakdown} returns: the section plus the per-character counts Phase 5 needs. */
export interface MemoryCollectionResult {
  breakdown: MemoryBreakdownInfo;
  byCharacter: Map<string, number>;
}

/** An empty Commonplace Book. */
export function emptyMemoryResult(): MemoryCollectionResult {
  return {
    breakdown: {
      total: 0,
      byKind: [],
      bySource: [],
      byWitnessedContext: [],
      withOccurredAt: 0,
      withNarrativeTime: 0,
      withEntities: 0,
      withEmbedding: 0,
      reinforcedTotal: 0,
      maxReinforcementCount: 0,
      charactersWithMemories: 0,
      cold: 0,
      digests: 0,
      keystones: 0,
      aboutOthers: 0,
      withRelatedLinks: 0,
    },
    byCharacter: new Map<string, number>(),
  };
}

/** No characters in the cast. */
export function emptyCharacterBreakdown(): CharacterBreakdownInfo {
  return {
    total: 0,
    vaultLinked: 0,
    vaultless: 0,
    npcs: 0,
    userControlled: 0,
    carinaAnswerers: 0,
    systemTransparent: 0,
    canDressThemselves: 0,
    canCreateOutfits: 0,
    canManageInventory: 0,
    canEditMemories: 0,
    coreWhisperOverrides: 0,
    archived: 0,
    withDefaultPartner: 0,
  };
}

/**
 * Instance settings as they read with no rows written — the same defaults
 * the settings readers fall back to, so a failed collector still reports
 * what an unconfigured instance genuinely looks like. The one figure that is
 * counted and not configured is null: nothing was counted.
 */
export function defaultInstanceSettings(): InstanceSettingsInfo {
  const consolidation = MemoryConsolidationSettingsSchema.parse({});
  const maintenance = MemoryMaintenanceSettingsSchema.parse({});
  const history = HistorySettingsSchema.parse({});
  return {
    unreadSettings: [],
    staleChatDays: 30,
    chatsEligibleForNextSweep: null,
    maxConcurrentJobs: 4,
    memoryRecall: {
      scopePolicy: 'down-weight',
      expandRelated: false,
      perTurnConversationSummaries: false,
    },
    memoryExtractionLimits: {
      enabled: false,
      maxPerHour: 20,
      softStartFraction: 0.7,
      softFloor: 0.7,
    },
    memoryMaintenance: {
      enabled: MEMORY_SETTING_DEFAULTS.maintenance.enabled,
      perCharacterCap: MEMORY_SETTING_DEFAULTS.maintenance.perCharacterCap,
      capOverrides: 0,
      phases: { ...maintenance.phases },
    },
    memoryConsolidation: {
      enabled: consolidation.enabled,
      profilePinned: false,
      watermark: consolidation.watermark,
      matureAfterDays: consolidation.matureAfterDays,
      coldRetentionDays: consolidation.coldRetentionDays,
    },
    memoryExtractionMode: { otherPass: MemoryExtractionModeSettingsSchema.parse({}).otherPass },
    brahmaConsole: { maxAgentTurns: DEFAULT_BRAHMA_MAX_AGENT_TURNS, inlineProfileSet: false },
    calliope: { maxAgentTurns: DEFAULT_CALLIOPE_MAX_AGENT_TURNS, profilePinned: false },
    history: {
      profilePinned: false,
      standingFactsCapWords: history.standingFactsCapWords,
      recentEntries: history.recentEntries,
    },
    characterGenerationParallelCalls: CharacterGenerationSettingsSchema.parse({}).maxParallelCalls,
    chatParallelCalls: ChatParallelCallsSettingsSchema.parse({}).maxParallelCalls,
    webSearchProvider: null,
    characterLogRetentionDays: CharacterLogSettingsSchema.parse({}).retentionDays,
    tabooPhrases: 0,
    lastMaintenanceSweepAt: null,
  };
}

/** An empty job queue. */
export function emptyBackgroundJobs(): BackgroundJobInfo {
  return {
    byStatus: [],
    byType: [],
    failed: [],
    attemptsExhausted: 0,
    oldestPendingScheduledAt: null,
  };
}

/** An embedding pipeline with nothing in it. */
export function emptyEmbeddingPipeline(): EmbeddingPipelineInfo {
  return {
    statusByEntityType: [],
    failed: 0,
    conversationChunks: { total: 0, unembedded: 0 },
    helpDocs: { total: 0, unembedded: 0 },
    helpDocChunks: { total: 0, unembedded: 0 },
    tfidfVocabularies: { count: 0, largestVocabulary: 0 },
    storedDimensions: [],
    activeProfileDimensions: null,
    dimensionMismatch: false,
  };
}

/** No terminal sessions. */
export function emptyTerminal(): TerminalInfo {
  return { totalSessions: 0, liveSessions: 0, nonZeroExits: 0, distinctShells: [] };
}

/** An empty stored-files ledger. */
export function emptyStorageStats(): StorageStats {
  return {
    totalFiles: 0,
    totalSize: 0,
    folders: [],
    folderCount: 0,
    generatedImagesByModel: [],
  };
}

/** The headline census. */
export async function collectDatabaseStats(userId: string): Promise<EnhancedDatabaseStats> {
  moduleLogger.debug('Collecting database statistics', { userId });

  const globalRepos = getRepositories();

  const [
    characters,
    favouriteCharacters,
    chats,
    memories,
    tags,
    projects,
    groups,
    profileRow,
    imageProfiles,
    embeddingProfiles,
  ] = await Promise.all([
    countRows('characters', 'WHERE "userId" = ?', [userId]),
    countRows('characters', 'WHERE "userId" = ? AND "isFavorite" = 1', [userId]),
    countRows('chats', 'WHERE "userId" = ?', [userId]),
    countRows('memories'),
    countRows('tags', 'WHERE "userId" = ?', [userId]),
    countRows('projects'),
    countRows('groups'),
    mainRow<{
      total: number;
      webSearchEnabled: number;
      toolUseEnabled: number;
      dangerousCompatible: number;
      cheap: number;
      withFallback: number;
      courier: number;
    }>(
      `SELECT COUNT(*)                                                     AS total,
              SUM(CASE WHEN "allowWebSearch" = 1 THEN 1 ELSE 0 END)        AS webSearchEnabled,
              SUM(CASE WHEN "allowToolUse" = 1 THEN 1 ELSE 0 END)          AS toolUseEnabled,
              SUM(CASE WHEN "isDangerousCompatible" = 1 THEN 1 ELSE 0 END) AS dangerousCompatible,
              SUM(CASE WHEN "isCheap" = 1 THEN 1 ELSE 0 END)               AS cheap,
              SUM(CASE WHEN "fallbackProfileId" IS NOT NULL
                        OR "allowTierFallback" = 1 THEN 1 ELSE 0 END)      AS withFallback,
              SUM(CASE WHEN "transport" = 'courier' THEN 1 ELSE 0 END)     AS courier
       FROM "connection_profiles" WHERE "userId" = ?`,
      [userId],
      'ledgers.connectionProfiles',
    ),
    countRows('image_profiles', 'WHERE "userId" = ?', [userId]),
    countRows('embedding_profiles', 'WHERE "userId" = ?', [userId]),
  ]);

  // Templates come through the repositories — built-ins are synthesized there
  // rather than being rows, so a COUNT(*) would undercount them.
  let promptTemplates = { total: 0, builtIn: 0, custom: 0 };
  try {
    const prompts = await globalRepos.promptTemplates.findAll();
    const builtIn = prompts.filter(p => p.isBuiltIn).length;
    promptTemplates = { total: prompts.length, builtIn, custom: prompts.length - builtIn };
  } catch (error) {
    moduleLogger.debug('Failed to count prompt templates', { error: getErrorMessage(error) });
  }

  let roleplayTemplates = { total: 0, builtIn: 0, custom: 0 };
  try {
    const rts = await globalRepos.roleplayTemplates.findAll();
    const builtIn = rts.filter(r => r.isBuiltIn).length;
    roleplayTemplates = { total: rts.length, builtIn, custom: rts.length - builtIn };
  } catch (error) {
    moduleLogger.debug('Failed to count roleplay templates', { error: getErrorMessage(error) });
  }

  return {
    characters,
    favoriteCharacters: favouriteCharacters,
    chats,
    memories,
    tags,
    projects,
    groups,
    connectionProfiles: {
      total: num(profileRow?.total),
      webSearchEnabled: num(profileRow?.webSearchEnabled),
      toolUseEnabled: num(profileRow?.toolUseEnabled),
      dangerousCompatible: num(profileRow?.dangerousCompatible),
      cheap: num(profileRow?.cheap),
      withFallback: num(profileRow?.withFallback),
      courier: num(profileRow?.courier),
    },
    imageProfiles,
    embeddingProfiles,
    promptTemplates,
    roleplayTemplates,
  };
}

/** Aggregate token/cost figures carried on the chat rows themselves. */
export async function collectChatStats(userId: string): Promise<ChatStatsInfo> {
  const row = await mainRow<{
    cost: number;
    prompt: number;
    completion: number;
    messages: number;
    cacheRead: number;
    cacheWrite: number;
    agentMode: number;
    dangerous: number;
  }>(
    `SELECT COALESCE(SUM("estimatedCostUSD"), 0)                     AS cost,
            COALESCE(SUM("totalPromptTokens"), 0)                    AS prompt,
            COALESCE(SUM("totalCompletionTokens"), 0)                AS completion,
            COALESCE(SUM("messageCount"), 0)                         AS messages,
            COALESCE(SUM("totalCacheReadTokens"), 0)                 AS cacheRead,
            COALESCE(SUM("totalCacheWriteTokens"), 0)                AS cacheWrite,
            SUM(CASE WHEN "agentModeEnabled" = 1 THEN 1 ELSE 0 END)  AS agentMode,
            SUM(CASE WHEN "isDangerousChat" = 1 THEN 1 ELSE 0 END)   AS dangerous
     FROM "chats" WHERE "userId" = ?`,
    [userId],
    'ledgers.chatStats',
  );

  return {
    totalEstimatedCostUSD: num(row?.cost),
    totalPromptTokens: num(row?.prompt),
    totalCompletionTokens: num(row?.completion),
    totalMessages: num(row?.messages),
    totalCacheReadTokens: num(row?.cacheRead),
    totalCacheWriteTokens: num(row?.cacheWrite),
    agentModeChats: num(row?.agentMode),
    dangerousChats: num(row?.dangerous),
  };
}

/** Shape of the chat collection: kinds, cast sizes, modes and pending work. */
export async function collectChatBreakdown(userId: string): Promise<ChatBreakdownInfo> {
  const [byType, histogram, flags, chatDocumentRows, multiDoc, byConciergeMode, byTurnMode, more] =
    await Promise.all([
    mainRows<{ chatType: string; count: number }>(
      `SELECT COALESCE("chatType", 'salon') AS chatType, COUNT(*) AS count
       FROM "chats" WHERE "userId" = ?
       GROUP BY chatType ORDER BY count DESC`,
      [userId],
      'ledgers.chatsByType',
    ),
    mainRows<{ participants: number; chats: number }>(
      // GROUP BY / ORDER BY the length *expression*, not the bare alias:
      // SQLite binds the bare name `participants` to the raw JSON column, so a
      // group-by on it buckets every distinct cast string separately instead of
      // rolling up by cast size.
      `SELECT json_array_length("participants") AS participants, COUNT(*) AS chats
       FROM "chats"
       WHERE "userId" = ? AND "participants" IS NOT NULL AND json_valid("participants")
       GROUP BY json_array_length("participants") ORDER BY json_array_length("participants")`,
      [userId],
      'ledgers.participantHistogram',
    ),
    mainRow<{
      paused: number;
      documentMode: number;
      equipped: number;
      pendingOutfits: number;
      narrative: number;
      withState: number;
    }>(
      `SELECT SUM(CASE WHEN "isPaused" = 1 THEN 1 ELSE 0 END)                        AS paused,
              SUM(CASE WHEN "documentEditingMode" = 1 THEN 1 ELSE 0 END)             AS documentMode,
              SUM(CASE WHEN "equippedOutfit" IS NOT NULL
                        AND "equippedOutfit" NOT IN ('', '{}') THEN 1 ELSE 0 END)    AS equipped,
              SUM(CASE WHEN "pendingOutfitNotifications" IS NOT NULL
                        AND "pendingOutfitNotifications" NOT IN ('', '{}', '[]') THEN 1 ELSE 0 END)
                                                                                     AS pendingOutfits,
              SUM(CASE WHEN "timelineMode" = 'narrative' THEN 1 ELSE 0 END)          AS narrative,
              SUM(CASE WHEN "state" IS NOT NULL
                        AND "state" NOT IN ('', '{}') THEN 1 ELSE 0 END)             AS withState
       FROM "chats" WHERE "userId" = ?`,
      [userId],
      'ledgers.chatFlags',
    ),
    countRows('chat_documents'),
    mainRow<{ n: number }>(
      `SELECT COUNT(*) AS n FROM (
         SELECT "chatId" FROM "chat_documents" WHERE "isActive" = 1
         GROUP BY "chatId" HAVING COUNT(*) > 1
       )`,
      [],
      'ledgers.multiDocumentChats',
    ),
    // The Concierge and turn-order questions only make sense for chats a
    // character sits in — Brahma and Calliope sessions have neither.
    mainRows<{ mode: string; count: number }>(
      `SELECT COALESCE("conciergeMode", 'unset') AS mode, COUNT(*) AS count
       FROM "chats" WHERE "userId" = ? AND COALESCE("chatType", 'salon') IN ('salon', 'autonomous')
       GROUP BY mode ORDER BY count DESC`,
      [userId],
      'ledgers.chatsByConciergeMode',
    ),
    mainRows<{ turnMode: string; count: number }>(
      `SELECT COALESCE("turnMode", 'default') AS turnMode, COUNT(*) AS count
       FROM "chats" WHERE "userId" = ? AND COALESCE("chatType", 'salon') IN ('salon', 'autonomous')
       GROUP BY turnMode ORDER BY count DESC`,
      [userId],
      'ledgers.chatsByTurnMode',
    ),
    // A query of its own, so a column this build lacks hollows out only these
    // lines rather than the older flags above.
    mainRow<{
      switched: number;
      inProjects: number;
      scenario: number;
      inventory: number;
      impersonating: number;
      disabledTools: number;
      crossVault: number;
    }>(
      `SELECT SUM(CASE WHEN "conciergeModeSetBy" = 'concierge' THEN 1 ELSE 0 END)         AS switched,
              SUM(CASE WHEN "projectId" IS NOT NULL THEN 1 ELSE 0 END)                    AS inProjects,
              SUM(CASE WHEN "scenarioText" IS NOT NULL
                        AND "scenarioText" != '' THEN 1 ELSE 0 END)                       AS scenario,
              SUM(CASE WHEN "equippedInventory" IS NOT NULL
                        AND "equippedInventory" NOT IN ('', '{}', '[]', 'null')
                       THEN 1 ELSE 0 END)                                                 AS inventory,
              SUM(CASE WHEN "impersonatingParticipantIds" IS NOT NULL
                        AND "impersonatingParticipantIds" NOT IN ('', '[]')
                       THEN 1 ELSE 0 END)                                                 AS impersonating,
              SUM(CASE WHEN ("disabledTools" IS NOT NULL AND "disabledTools" NOT IN ('', '[]'))
                        OR ("disabledToolGroups" IS NOT NULL
                            AND "disabledToolGroups" NOT IN ('', '[]'))
                       THEN 1 ELSE 0 END)                                                 AS disabledTools,
              SUM(CASE WHEN "allowCrossCharacterVaultReads" = 1 THEN 1 ELSE 0 END)        AS crossVault
       FROM "chats" WHERE "userId" = ?`,
      [userId],
      'ledgers.chatFlagsExtended',
    ),
  ]);

  return {
    byType: byType.map(r => ({ chatType: r.chatType, count: num(r.count) })),
    participantHistogram: histogram.map(r => ({
      participants: num(r.participants),
      chats: num(r.chats),
    })),
    pausedChats: num(flags?.paused),
    documentModeChats: num(flags?.documentMode),
    chatDocumentRows,
    multiDocumentChats: num(multiDoc?.n),
    chatsWithEquippedOutfit: num(flags?.equipped),
    pendingOutfitNotificationChats: num(flags?.pendingOutfits),
    narrativeTimelineChats: num(flags?.narrative),
    chatsWithNonEmptyState: num(flags?.withState),
    byConciergeMode: byConciergeMode.map(r => ({ mode: r.mode, count: num(r.count) })),
    conciergeSwitchedChats: num(more?.switched),
    byTurnMode: byTurnMode.map(r => ({ turnMode: r.turnMode, count: num(r.count) })),
    inProjects: num(more?.inProjects),
    withScenario: num(more?.scenario),
    withEquippedInventory: num(more?.inventory),
    impersonatingChats: num(more?.impersonating),
    withDisabledTools: num(more?.disabledTools),
    crossVaultReadChats: num(more?.crossVault),
  };
}

/**
 * The per-chat side tables. One query per table on purpose: each helper
 * returns zero on its own when a table is missing, so one absent table costs
 * one line of the section.
 */
export async function collectSalonRecords(): Promise<SalonRecordsInfo> {
  const [
    rounds,
    openRounds,
    informs,
    pendingInforms,
    permanentInforms,
    annotations,
    outfitHistory,
    wearLedger,
    avatarTimeline,
    disguise,
    heldMail,
    cursors,
  ] = await Promise.all([
    countRows('storyteller_rounds'),
    countRows('storyteller_rounds', `WHERE "status" != 'closed'`),
    countRows('chat_informs'),
    countRows('chat_informs', 'WHERE "consumedAt" IS NULL AND "permanent" = 0'),
    countRows('chat_informs', 'WHERE "permanent" = 1'),
    countRows('conversation_annotations'),
    countRows('chat_wardrobe_history'),
    mainRow<{ rows: number; wears: number }>(
      `SELECT COUNT(*) AS rows, COALESCE(SUM("wearCount"), 0) AS wears FROM "wardrobe_wear_stats"`,
      [],
      'ledgers.wearLedger',
    ),
    countRows('chat_avatar_timeline'),
    mainRow<{ entries: number; chats: number }>(
      `SELECT COUNT(*) AS entries, COUNT(DISTINCT "chatId") AS chats FROM "chat_disguise_timeline"`,
      [],
      'ledgers.disguiseTimeline',
    ),
    countRows('held_mail'),
    countRows('memory_extraction_cursors'),
  ]);

  return {
    storytellerRounds: { total: rounds, open: openRounds },
    informs: { total: informs, pending: pendingInforms, permanent: permanentInforms },
    annotations,
    outfitHistoryEntries: outfitHistory,
    wearLedger: { rows: num(wearLedger?.rows), totalWears: num(wearLedger?.wears) },
    avatarTimelineEntries: avatarTimeline,
    disguiseTimeline: { entries: num(disguise?.entries), chats: num(disguise?.chats) },
    heldMail,
    extractionCursors: cursors,
  };
}

/**
 * Running histories and scene closes (4.19): how many histories are kept and
 * swept, what they have filed and what still waits for review, and how many
 * stretches of chat have been closed. Counts only: a filing's leads, facts and
 * proposed text, and a close's record, are never read.
 *
 * One query per table, as in {@link collectSalonRecords}, so a database from
 * before 4.19 costs this section its lines and nothing else.
 */
export async function collectHistoryRecords(): Promise<HistoryRecordsInfo> {
  const [byOwnerKind, sweep, filings, cursors, closes, memories] = await Promise.all([
    mainRows<{ ownerKind: string; count: number }>(
      `SELECT "ownerKind" AS ownerKind, COUNT(*) AS count
       FROM "histories" GROUP BY "ownerKind" ORDER BY count DESC, "ownerKind"`,
      [],
      'ledgers.historiesByOwnerKind',
    ),
    mainRow<{ sweepEnabled: number; lastSweptAt: string | null }>(
      `SELECT SUM(CASE WHEN "sweepEnabled" = 1 THEN 1 ELSE 0 END) AS sweepEnabled,
              MAX("lastSweptAt")                                   AS lastSweptAt
       FROM "histories"`,
      [],
      'ledgers.historySweeps',
    ),
    mainRow<{
      entries: number;
      fromSweeps: number;
      fromCloses: number;
      unreviewed: number;
      discarded: number;
      proposals: number;
      pendingProposals: number;
    }>(
      `SELECT SUM(CASE WHEN "kind" = 'entry' THEN 1 ELSE 0 END)                             AS entries,
              SUM(CASE WHEN "kind" = 'entry' AND "origin" = 'sweep' THEN 1 ELSE 0 END)      AS fromSweeps,
              SUM(CASE WHEN "kind" = 'entry' AND "origin" = 'close' THEN 1 ELSE 0 END)      AS fromCloses,
              SUM(CASE WHEN "kind" = 'entry' AND "status" = 'unreviewed' THEN 1 ELSE 0 END) AS unreviewed,
              SUM(CASE WHEN "kind" = 'entry' AND "status" = 'discarded' THEN 1 ELSE 0 END)  AS discarded,
              SUM(CASE WHEN "kind" = 'standing-proposal' THEN 1 ELSE 0 END)                 AS proposals,
              SUM(CASE WHEN "kind" = 'standing-proposal'
                        AND "status" = 'pending' THEN 1 ELSE 0 END)                         AS pendingProposals
       FROM "history_filings"`,
      [],
      'ledgers.historyFilings',
    ),
    countRows('history_sweep_cursors'),
    mainRow<{ filed: number; dismissed: number; chats: number }>(
      `SELECT SUM(CASE WHEN "kind" = 'filed' THEN 1 ELSE 0 END)     AS filed,
              SUM(CASE WHEN "kind" = 'dismissed' THEN 1 ELSE 0 END) AS dismissed,
              COUNT(DISTINCT "chatId")                              AS chats
       FROM "chat_scene_closes"`,
      [],
      'ledgers.sceneCloses',
    ),
    countRows('memories', 'WHERE "sceneCloseId" IS NOT NULL'),
  ]);

  const rows = byOwnerKind.map(r => ({ ownerKind: r.ownerKind, count: num(r.count) }));
  const info: HistoryRecordsInfo = {
    histories: {
      total: rows.reduce((sum, r) => sum + r.count, 0),
      byOwnerKind: rows,
      sweepEnabled: num(sweep?.sweepEnabled),
      lastSweptAt: sweep?.lastSweptAt ?? null,
    },
    entries: {
      total: num(filings?.entries),
      fromSweeps: num(filings?.fromSweeps),
      fromCloses: num(filings?.fromCloses),
      unreviewed: num(filings?.unreviewed),
      discarded: num(filings?.discarded),
    },
    standingProposals: { total: num(filings?.proposals), pending: num(filings?.pendingProposals) },
    sweepCursors: cursors,
    sceneCloses: {
      filed: num(closes?.filed),
      dismissed: num(closes?.dismissed),
      chats: num(closes?.chats),
    },
    memoriesFromSceneCloses: memories,
  };
  moduleLogger.debug('Collected history and scene-close records', {
    histories: info.histories.total,
    entries: info.entries.total,
    sceneCloses: info.sceneCloses.filed + info.sceneCloses.dismissed,
  });
  return info;
}

/** The private character rooms: lifecycle, schedule, budgets and visibility. */
export async function collectAutonomousRooms(userId: string): Promise<AutonomousRoomInfo> {
  const nowIso = new Date().toISOString();

  const [total, byRunState, byVisibility, counts] = await Promise.all([
    countRows('chats', `WHERE "userId" = ? AND "chatType" = 'autonomous'`, [userId]),
    mainRows<{ runState: string; count: number }>(
      `SELECT COALESCE("runState", 'idle') AS runState, COUNT(*) AS count
       FROM "chats" WHERE "userId" = ? AND "chatType" = 'autonomous'
       GROUP BY runState ORDER BY count DESC`,
      [userId],
      'ledgers.autonomousRunState',
    ),
    mainRows<{ visibility: string; count: number }>(
      `SELECT COALESCE("runVisibility", 'inherit') AS visibility, COUNT(*) AS count
       FROM "chats" WHERE "userId" = ? AND "chatType" = 'autonomous'
       GROUP BY visibility ORDER BY count DESC`,
      [userId],
      'ledgers.autonomousVisibility',
    ),
    mainRow<{
      scheduled: number;
      overdue: number;
      turns: number;
      tokens: number;
      wallClock: number;
      spend: number;
      destructive: number;
    }>(
      `SELECT SUM(CASE WHEN "scheduleCron" IS NOT NULL THEN 1 ELSE 0 END)               AS scheduled,
              SUM(CASE WHEN "scheduleNextRunAt" IS NOT NULL
                        AND "scheduleNextRunAt" < ? THEN 1 ELSE 0 END)                  AS overdue,
              SUM(CASE WHEN "budgetMaxTurns" IS NOT NULL THEN 1 ELSE 0 END)             AS turns,
              SUM(CASE WHEN "budgetMaxTokens" IS NOT NULL THEN 1 ELSE 0 END)            AS tokens,
              SUM(CASE WHEN "budgetMaxWallClockMs" IS NOT NULL THEN 1 ELSE 0 END)       AS wallClock,
              SUM(CASE WHEN "budgetEstimatedSpendCapUSD" IS NOT NULL THEN 1 ELSE 0 END) AS spend,
              SUM(CASE WHEN "runDestructiveToolsAllowed" = 1 THEN 1 ELSE 0 END)         AS destructive
       FROM "chats" WHERE "userId" = ? AND "chatType" = 'autonomous'`,
      [nowIso, userId],
      'ledgers.autonomousBudgets',
    ),
  ]);

  return {
    total,
    byRunState: byRunState.map(r => ({ runState: r.runState, count: num(r.count) })),
    scheduled: num(counts?.scheduled),
    overdue: num(counts?.overdue),
    withTurnBudget: num(counts?.turns),
    withTokenBudget: num(counts?.tokens),
    withWallClockBudget: num(counts?.wallClock),
    withSpendCap: num(counts?.spend),
    destructiveToolsAllowed: num(counts?.destructive),
    byVisibility: byVisibility.map(r => ({ visibility: r.visibility, count: num(r.count) })),
  };
}

/**
 * The Commonplace Book, in the episodic-recall era.
 *
 * Also returns the per-character memory counts, which Phase 5's top-ten table
 * needs — one GROUP BY instead of one query per character.
 */
export async function collectMemoryBreakdown(): Promise<MemoryCollectionResult> {
  const [totals, byKind, bySource, byWitnessed, perCharacter, tiers] = await Promise.all([
    mainRow<{
      total: number;
      occurredAt: number;
      narrativeTime: number;
      entities: number;
      embedded: number;
      reinforced: number;
      maxReinforcement: number;
    }>(
      `SELECT COUNT(*)                                                            AS total,
              SUM(CASE WHEN "occurredAt" IS NOT NULL THEN 1 ELSE 0 END)           AS occurredAt,
              SUM(CASE WHEN "narrativeTime" IS NOT NULL
                        AND "narrativeTime" != '' THEN 1 ELSE 0 END)              AS narrativeTime,
              SUM(CASE WHEN "entities" IS NOT NULL
                        AND "entities" NOT IN ('', '[]') THEN 1 ELSE 0 END)       AS entities,
              SUM(CASE WHEN "embedding" IS NOT NULL THEN 1 ELSE 0 END)            AS embedded,
              COALESCE(SUM("reinforcementCount"), 0)                              AS reinforced,
              COALESCE(MAX("reinforcementCount"), 0)                              AS maxReinforcement
       FROM "memories"`,
      [],
      'ledgers.memoryTotals',
    ),
    mainRows<{ kind: string; count: number }>(
      `SELECT COALESCE("kind", 'semantic') AS kind, COUNT(*) AS count
       FROM "memories" GROUP BY kind ORDER BY count DESC`,
      [],
      'ledgers.memoriesByKind',
    ),
    mainRows<{ source: string; count: number }>(
      `SELECT COALESCE("source", 'MANUAL') AS source, COUNT(*) AS count
       FROM "memories" GROUP BY source ORDER BY count DESC`,
      [],
      'ledgers.memoriesBySource',
    ),
    mainRows<{ witnessedContext: string; count: number }>(
      `SELECT COALESCE("witnessedContext", 'unrecorded') AS witnessedContext, COUNT(*) AS count
       FROM "memories" GROUP BY witnessedContext ORDER BY count DESC`,
      [],
      'ledgers.memoriesByWitnessedContext',
    ),
    mainRows<{ characterId: string; count: number }>(
      `SELECT "characterId" AS characterId, COUNT(*) AS count
       FROM "memories" GROUP BY "characterId"`,
      [],
      'ledgers.memoriesByCharacter',
    ),
    // The 4.10–4.11 columns, in a query of their own (see the chat flags).
    mainRow<{
      cold: number;
      digests: number;
      keystones: number;
      aboutOthers: number;
      related: number;
    }>(
      `SELECT SUM(CASE WHEN "tier" = 'cold' THEN 1 ELSE 0 END)                        AS cold,
              SUM(CASE WHEN "consolidatedFrom" IS NOT NULL
                        AND "consolidatedFrom" NOT IN ('', '[]') THEN 1 ELSE 0 END)   AS digests,
              SUM(CASE WHEN "keystone" = 1 THEN 1 ELSE 0 END)                         AS keystones,
              SUM(CASE WHEN "aboutCharacterId" IS NOT NULL
                        AND "aboutCharacterId" != "characterId" THEN 1 ELSE 0 END)    AS aboutOthers,
              SUM(CASE WHEN "relatedMemoryIds" IS NOT NULL
                        AND "relatedMemoryIds" NOT IN ('', '[]') THEN 1 ELSE 0 END)   AS related
       FROM "memories"`,
      [],
      'ledgers.memoryTiers',
    ),
  ]);

  const byCharacter = new Map<string, number>();
  for (const row of perCharacter) {
    byCharacter.set(row.characterId, num(row.count));
  }

  return {
    breakdown: {
      total: num(totals?.total),
      byKind: byKind.map(r => ({ kind: r.kind, count: num(r.count) })),
      bySource: bySource.map(r => ({ source: r.source, count: num(r.count) })),
      byWitnessedContext: byWitnessed.map(r => ({
        witnessedContext: r.witnessedContext,
        count: num(r.count),
      })),
      withOccurredAt: num(totals?.occurredAt),
      withNarrativeTime: num(totals?.narrativeTime),
      withEntities: num(totals?.entities),
      withEmbedding: num(totals?.embedded),
      reinforcedTotal: num(totals?.reinforced),
      maxReinforcementCount: num(totals?.maxReinforcement),
      charactersWithMemories: byCharacter.size,
      cold: num(tiers?.cold),
      digests: num(tiers?.digests),
      keystones: num(tiers?.keystones),
      aboutOthers: num(tiers?.aboutOthers),
      withRelatedLinks: num(tiers?.related),
    },
    byCharacter,
  };
}

/** Who is in the cast, and what they are allowed to do. */
export async function collectCharacterBreakdown(userId: string): Promise<CharacterBreakdownInfo> {
  const row = await mainRow<{
    total: number;
    vaultLinked: number;
    npcs: number;
    userControlled: number;
    carina: number;
    transparent: number;
    dress: number;
    outfits: number;
    inventory: number;
    memoryEdit: number;
    coreWhisper: number;
  }>(
    `SELECT COUNT(*)                                                                     AS total,
            SUM(CASE WHEN "characterDocumentMountPointId" IS NOT NULL THEN 1 ELSE 0 END) AS vaultLinked,
            SUM(CASE WHEN "npc" = 1 THEN 1 ELSE 0 END)                                   AS npcs,
            SUM(CASE WHEN "controlledBy" = 'user' THEN 1 ELSE 0 END)                     AS userControlled,
            SUM(CASE WHEN "canBeCarina" = 1 THEN 1 ELSE 0 END)                           AS carina,
            SUM(CASE WHEN "systemTransparency" = 1 THEN 1 ELSE 0 END)                    AS transparent,
            -- Effective permission, matching the runtime null-safe check
            -- (\`canDressThemselves !== false\` in pseudo-tool.service.ts): NULL and 1
            -- both mean allowed, only an explicit 0 denies. \`IS NOT 0\` counts both.
            SUM(CASE WHEN "canDressThemselves" IS NOT 0 THEN 1 ELSE 0 END)               AS dress,
            SUM(CASE WHEN "canCreateOutfits" IS NOT 0 THEN 1 ELSE 0 END)                 AS outfits,
            SUM(CASE WHEN "canManageInventory" IS NOT 0 THEN 1 ELSE 0 END)               AS inventory,
            -- Memory editing is granted, never assumed: only an explicit 1 allows.
            SUM(CASE WHEN "canEditMemories" = 1 THEN 1 ELSE 0 END)                        AS memoryEdit,
            SUM(CASE WHEN "coreWhisperEnabled" IS NOT NULL THEN 1 ELSE 0 END)            AS coreWhisper
     FROM "characters" WHERE "userId" = ?`,
    [userId],
    'ledgers.characterBreakdown',
  );

  // A query of its own, so these two lines can fail without taking the
  // permission counts above down with them.
  const extra = await mainRow<{ archived: number; partner: number }>(
    `SELECT SUM(CASE WHEN "archivedAt" IS NOT NULL THEN 1 ELSE 0 END)       AS archived,
            SUM(CASE WHEN "defaultPartnerId" IS NOT NULL THEN 1 ELSE 0 END) AS partner
     FROM "characters" WHERE "userId" = ?`,
    [userId],
    'ledgers.characterBreakdownExtra',
  );

  const total = num(row?.total);
  const vaultLinked = num(row?.vaultLinked);

  return {
    total,
    vaultLinked,
    vaultless: Math.max(0, total - vaultLinked),
    npcs: num(row?.npcs),
    userControlled: num(row?.userControlled),
    carinaAnswerers: num(row?.carina),
    systemTransparent: num(row?.transparent),
    canDressThemselves: num(row?.dress),
    canCreateOutfits: num(row?.outfits),
    canManageInventory: num(row?.inventory),
    canEditMemories: num(row?.memoryEdit),
    coreWhisperOverrides: num(row?.coreWhisper),
    archived: num(extra?.archived),
    withDefaultPartner: num(extra?.partner),
  };
}

/**
 * The feature dials as they read with no settings row at all.
 *
 * Written out in full rather than left as a `null` fallback: if the collector
 * fails, the report should say "everything at its default" — which is what an
 * unconfigured instance genuinely looks like — instead of dropping the section.
 * Values mirror the defaults in `InstanceSettingsSchema`.
 */
export function defaultFeatureConfig(): FeatureConfigInfo {
  return {
    concierge: conciergeFeatureConfig(null),
    cheapLLM: {
      strategy: 'PROVIDER_CHEAPEST',
      defaultProfileSet: false,
      fallbackToLocal: true,
      allowCheapFallback: false,
      outfitSelectionProfileSet: false,
    },
    contextCompression: {
      enabled: true,
      windowSize: 5,
      compressionTargetTokens: 800,
      systemPromptTargetTokens: 1500,
      projectContextReinjectInterval: 5,
    },
    agentMode: { maxTurns: 10, defaultEnabled: false },
    storyBackgrounds: { enabled: false, hasDefaultImageProfile: false },
    wardrobeImages: { hasDesignatedImageProfile: false, generateFromTools: false },
    dynamicBackgrounds: { enabled: false, allowUncensored: false, refreshMinutes: 3 },
    timestamps: { mode: 'NONE', format: 'FRIENDLY', autoPrepend: true, useFictionalTime: false },
    autoLock: { enabled: false, idleMinutes: 15 },
    memoryCascade: {
      onMessageDelete: 'ASK_EVERY_TIME',
      onSwipeRegenerate: 'DELETE_MEMORIES',
    },
    autoDetectRng: true,
    customTools: true,
    customToolTriggers: false,
    customToolIntervention: true,
    avatarDisplay: { mode: 'ALWAYS', style: 'CIRCULAR' },
    coreWhisper: {
      enabled: true,
      interval: 12,
      silenceThreshold: 3,
      packetTokenBudget: 4096,
      fireOnContextTransition: true,
    },
    thinkingDisplay: { defaultVisible: true, defaultCollapsed: true },
    answerConfirmation: { enabled: false },
    autonomousRoomDefaults: AutonomousRoomSettingsSchema.parse({}),
    textReplacements: { enabled: true, rules: 0, enabledRules: 0 },
    composerSpellcheck: true,
    composer: {
      compositionModeDefault: false,
      emoji: true,
      unicode: true,
      slashCommands: true,
      docReferences: true,
    },
    smartTypography: { displayQuotes: false, dashes: true, ellipsis: true, punctuationWarnings: true },
    tokenDisplay: {
      perMessageTokens: false,
      perMessageCost: false,
      chatTotals: false,
    },
    defaultRoleplayTemplateSet: false,
    timezoneSet: false,
    impersonationVoiceMode: 'off',
    autoScrollOnResponseComplete: false,
    imageDescriptionProfileConfigured: false,
    uncensoredVisionProfileConfigured: false,
  };
}

/**
 * The Concierge's settings as the report prints them — read through
 * `readConciergeSettings`, so a missing row or field reads as its default.
 */
function conciergeFeatureConfig(
  chatSettings: Parameters<typeof readConciergeSettings>[0],
): FeatureConfigInfo['concierge'] {
  const cs = readConciergeSettings(chatSettings);
  return {
    enabled: cs.enabled,
    newChatsStartAs: cs.newChatsStartAs,
    autoSwitchAfterRefusals: cs.autoSwitchAfterRefusals,
    display: { mode: cs.display.mode, showWarningBadges: cs.display.showWarningBadges },
    desk: {
      textProfileSet: !!cs.uncensoredTextProfileId,
      imageProfileSet: !!cs.uncensoredImageProfileId,
      visionProfileSet: !!cs.uncensoredVisionProfileId,
      imagePromptProfileSet: !!cs.imagePromptProfileId,
    },
    preScreen: {
      enabled: cs.preScreen.enabled,
      threshold: cs.preScreen.threshold,
      scanTextChat: cs.preScreen.scanTextChat,
      scanImagePrompts: cs.preScreen.scanImagePrompts,
      scanImageGeneration: cs.preScreen.scanImageGeneration,
      customClassificationPrompt: !!cs.preScreen.customClassificationPrompt,
    },
    summaryClassification: cs.preScreen.summaryClassification,
  };
}

/** Every feature dial among the instance preferences, with its effective value. */
export async function collectFeatureConfig(): Promise<FeatureConfigInfo> {
  const chatSettings = await getInstanceSettings();

  const cc = chatSettings?.contextCompressionSettings;
  const am = chatSettings?.agentModeSettings;
  const sb = chatSettings?.storyBackgroundsSettings;
  const ts = chatSettings?.defaultTimestampConfig;
  const al = chatSettings?.autoLockSettings;
  const mc = chatSettings?.memoryCascadePreferences;
  const cw = chatSettings?.coreWhisper;
  const td = chatSettings?.thinkingDisplay;
  const ac = chatSettings?.answerConfirmationSettings;
  const cheap = chatSettings?.cheapLLMSettings;
  const st = chatSettings?.smartTypographySettings;
  const tok = chatSettings?.tokenDisplaySettings;
  const ar = AutonomousRoomSettingsSchema.parse(chatSettings?.autonomousRoomSettings ?? {});

  const [ruleRow] = await Promise.all([
    mainRow<{ total: number; enabled: number }>(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN "enabled" = 1 THEN 1 ELSE 0 END) AS enabled
       FROM "text_replacement_rules"`,
      [],
      'ledgers.textReplacementRules',
    ),
  ]);

  return {
    concierge: conciergeFeatureConfig(chatSettings),
    cheapLLM: {
      strategy: cheap?.strategy ?? 'PROVIDER_CHEAPEST',
      defaultProfileSet: !!(cheap?.defaultCheapProfileId ?? cheap?.userDefinedProfileId),
      fallbackToLocal: cheap?.fallbackToLocal ?? true,
      allowCheapFallback: cheap?.allowCheapFallback ?? false,
      outfitSelectionProfileSet: !!cheap?.outfitSelectionProfileId,
    },
    contextCompression: {
      enabled: cc?.enabled ?? true,
      windowSize: cc?.windowSize ?? 5,
      compressionTargetTokens: cc?.compressionTargetTokens ?? 800,
      systemPromptTargetTokens: cc?.systemPromptTargetTokens ?? 1500,
      projectContextReinjectInterval: cc?.projectContextReinjectInterval ?? 5,
    },
    agentMode: {
      maxTurns: am?.maxTurns ?? 10,
      defaultEnabled: am?.defaultEnabled ?? false,
    },
    storyBackgrounds: {
      enabled: sb?.enabled ?? false,
      hasDefaultImageProfile: !!sb?.defaultImageProfileId,
    },
    wardrobeImages: {
      hasDesignatedImageProfile: !!chatSettings?.wardrobeImageSettings?.imageProfileId,
      generateFromTools: chatSettings?.wardrobeImageSettings?.generateFromTools ?? false,
    },
    dynamicBackgrounds: {
      enabled: chatSettings?.dynamicBackgrounds?.enabled ?? false,
      allowUncensored: chatSettings?.dynamicBackgrounds?.allowUncensored ?? false,
      refreshMinutes: chatSettings?.dynamicBackgrounds?.refreshMinutes ?? 3,
    },
    timestamps: {
      mode: ts?.mode ?? 'NONE',
      format: ts?.format ?? 'FRIENDLY',
      autoPrepend: ts?.autoPrepend ?? true,
      useFictionalTime: ts?.useFictionalTime ?? false,
    },
    autoLock: {
      enabled: al?.enabled ?? false,
      idleMinutes: al?.idleMinutes ?? 15,
    },
    memoryCascade: {
      onMessageDelete: mc?.onMessageDelete ?? 'ASK_EVERY_TIME',
      onSwipeRegenerate: mc?.onSwipeRegenerate ?? 'DELETE_MEMORIES',
    },
    autoDetectRng: chatSettings?.autoDetectRng ?? true,
    customTools: chatSettings?.customTools ?? true,
    customToolTriggers: chatSettings?.customToolTriggers ?? false,
    customToolIntervention: chatSettings?.customToolIntervention ?? true,
    avatarDisplay: {
      mode: chatSettings?.avatarDisplayMode ?? 'ALWAYS',
      style: chatSettings?.avatarDisplayStyle ?? 'CIRCULAR',
    },
    coreWhisper: {
      enabled: cw?.enabled ?? true,
      interval: cw?.interval ?? 12,
      silenceThreshold: cw?.silenceThreshold ?? 3,
      packetTokenBudget: cw?.packetTokenBudget ?? 4096,
      fireOnContextTransition: cw?.fireOnContextTransition ?? true,
    },
    thinkingDisplay: {
      defaultVisible: td?.defaultVisible ?? true,
      defaultCollapsed: td?.defaultCollapsed ?? true,
    },
    answerConfirmation: { enabled: ac?.enabled ?? false },
    autonomousRoomDefaults: {
      dailyTokenBudget: ar.dailyTokenBudget,
      defaultFreshnessWindowMs: ar.defaultFreshnessWindowMs,
      visibilityDefault: ar.visibilityDefault,
      destructiveToolPolicy: ar.destructiveToolPolicy,
    },
    textReplacements: {
      enabled: chatSettings?.textReplacementsEnabled ?? true,
      rules: num(ruleRow?.total),
      enabledRules: num(ruleRow?.enabled),
    },
    composerSpellcheck: chatSettings?.composerSpellcheck ?? true,
    composer: {
      compositionModeDefault: chatSettings?.compositionModeDefault ?? false,
      emoji: chatSettings?.composerEmoji ?? true,
      unicode: chatSettings?.composerUnicode ?? true,
      slashCommands: chatSettings?.composerSlashCommands ?? true,
      docReferences: chatSettings?.composerDocReferences ?? true,
    },
    smartTypography: {
      displayQuotes: st?.displayQuotes ?? false,
      dashes: st?.dashes ?? true,
      ellipsis: st?.ellipsis ?? true,
      punctuationWarnings: st?.punctuationWarnings ?? true,
    },
    tokenDisplay: {
      perMessageTokens: tok?.showPerMessageTokens ?? false,
      perMessageCost: tok?.showPerMessageCost ?? false,
      chatTotals: tok?.showChatTotals ?? false,
    },
    defaultRoleplayTemplateSet: !!chatSettings?.defaultRoleplayTemplateId,
    timezoneSet: !!chatSettings?.timezone,
    impersonationVoiceMode: chatSettings?.impersonationVoiceMode ?? 'off',
    autoScrollOnResponseComplete: chatSettings?.autoScrollOnResponseComplete ?? false,
    imageDescriptionProfileConfigured: !!chatSettings?.imageDescriptionProfileId,
    uncensoredVisionProfileConfigured:
      !!readConciergeSettings(chatSettings).uncensoredVisionProfileId,
  };
}

/**
 * Instance-wide knobs, plus the derived "how many chats does the next sweep
 * actually touch" figure.
 *
 * The eligibility count goes through the same `resolveStaleChatDays` +
 * `isStale` pair the maintenance sweep uses, so the number the report prints
 * and the number the sweep acts on can never disagree.
 */
export async function collectInstanceSettings(userId: string): Promise<InstanceSettingsInfo> {
  const unreadSettings: InstanceSettingKey[] = [];
  /** A setting as stored; `standIn`, and its key on the list, when it cannot be read. */
  const shown = async <T>(key: InstanceSettingKey, standIn: T, read: () => Promise<T>): Promise<T> => {
    const found = await readOr(null, async () => ({ value: await read() }), 'the report says that the setting could not be read');
    if (found) return found.value;
    unreadSettings.push(key);
    return standIn;
  };
  const [
    staleChatDays,
    maxConcurrentJobs,
    recall,
    extraction,
    maintenance,
    lastSweep,
    consolidation,
    extractionMode,
    brahma,
    calliope,
    taboo,
    history,
    characterGeneration,
    chatParallelCalls,
    webSearch,
    characterLog,
  ] = await Promise.all([
      // The sweeps do nothing without their window, so the report says that it
      // could not be read, and still gives the settings beside it.
      resolveStaleChatDays().catch((error) => {
        moduleLogger.warn('The stale-chat window could not be read', { error: getErrorMessage(error) });
        return null;
      }),
      shown('maxConcurrentJobs', 0, getMaxConcurrentJobs),
      shown('memoryRecall', MemoryRecallSettingsSchema.parse({}), getMemoryRecallSettings),
      shown('memoryExtractionLimits', MemoryExtractionLimitsSchema.parse({}), getMemoryExtractionLimits),
      shown('memoryMaintenance', MemoryMaintenanceSettingsSchema.parse({}), getMemoryMaintenanceSettings),
      shown('lastMaintenanceSweepAt', null, getLastMaintenanceSweepAt),
      shown('memoryConsolidation', MemoryConsolidationSettingsSchema.parse({}), getMemoryConsolidationSettings),
      shown('memoryExtractionMode', MemoryExtractionModeSettingsSchema.parse({}), getMemoryExtractionModeSettings),
      shown('brahmaConsole', BrahmaConsoleSettingsSchema.parse({}), getBrahmaConsoleSettings),
      shown('calliope', CalliopeSettingsSchema.parse({}), getCalliopeSettings),
      shown('taboo', TabooSettingsSchema.parse({}), getTabooSettings),
      shown('history', HistorySettingsSchema.parse({}), getHistorySettings),
      shown('characterGeneration', CharacterGenerationSettingsSchema.parse({}), getCharacterGenerationSettings),
      shown('chatParallelCalls', ChatParallelCallsSettingsSchema.parse({}), getChatParallelCallsSettings),
      shown('webSearch', WebSearchSettingsSchema.parse({}), getWebSearchSettings),
      shown('characterLog', CharacterLogSettingsSchema.parse({}), getCharacterLogSettings),
    ]);

  let eligible: number | null = null;
  try {
    if (staleChatDays !== null) {
      const cutoffMs = retentionCutoff(staleChatDays).getTime();
      const repos = getRepositories();
      const candidates = await mainRowsOrFail<{ id: string; updatedAt: string }>(
        `SELECT "id", "updatedAt" FROM "chats"
         WHERE "userId" = ? AND "updatedAt" < ?`,
        [userId, new Date(cutoffMs).toISOString()],
      );
      eligible = await withStrictRepositoryFailures(async () => {
        let stale = 0;
        for (const candidate of candidates) {
          if (await isStale(candidate, cutoffMs, repos)) stale++;
        }
        return stale;
      });
    }
  } catch (error) {
    moduleLogger.warn('The chats eligible for the next sweep could not be counted', {
      error: getErrorMessage(error),
    });
  }

  return {
    unreadSettings,
    staleChatDays,
    chatsEligibleForNextSweep: eligible,
    maxConcurrentJobs,
    memoryRecall: {
      scopePolicy: recall.scopePolicy,
      expandRelated: recall.expandRelated,
      perTurnConversationSummaries: recall.perTurnConversationSummaries,
    },
    memoryExtractionLimits: {
      enabled: extraction.enabled,
      maxPerHour: extraction.maxPerHour,
      softStartFraction: extraction.softStartFraction,
      softFloor: extraction.softFloor,
    },
    memoryMaintenance: {
      enabled: maintenance.enabled,
      perCharacterCap: maintenance.perCharacterCap,
      capOverrides: Object.keys(maintenance.perCharacterCapOverrides).length,
      phases: {
        foldNearDuplicates: maintenance.phases.foldNearDuplicates,
        demote: maintenance.phases.demote,
        retire: maintenance.phases.retire,
      },
    },
    memoryConsolidation: {
      enabled: consolidation.enabled,
      profilePinned: !!consolidation.connectionProfileId,
      watermark: consolidation.watermark,
      matureAfterDays: consolidation.matureAfterDays,
      coldRetentionDays: consolidation.coldRetentionDays,
    },
    memoryExtractionMode: { otherPass: extractionMode.otherPass },
    brahmaConsole: {
      maxAgentTurns: brahma.maxAgentTurns,
      inlineProfileSet: !!brahma.inlineConnectionProfileId,
    },
    calliope: {
      maxAgentTurns: calliope.maxAgentTurns,
      profilePinned: !!calliope.connectionProfileId,
    },
    history: {
      profilePinned: !!history.profileId,
      standingFactsCapWords: history.standingFactsCapWords,
      recentEntries: history.recentEntries,
    },
    characterGenerationParallelCalls: characterGeneration.maxParallelCalls,
    chatParallelCalls: chatParallelCalls.maxParallelCalls,
    webSearchProvider: webSearch.providerName ?? null,
    characterLogRetentionDays: characterLog.retentionDays,
    // The count alone: a taboo list is, by its nature, words the operator
    // would rather not see repeated.
    tabooPhrases: taboo.phrases.length,
    lastMaintenanceSweepAt: lastSweep ? lastSweep.toISOString() : null,
  };
}

/** The job queue: what is waiting, what is stuck and what gave up. */
export async function collectBackgroundJobs(userId: string): Promise<BackgroundJobInfo> {
  const [byStatus, byType, failed, exhausted, oldestPending] = await Promise.all([
    mainRows<{ status: string; count: number }>(
      `SELECT COALESCE("status", 'PENDING') AS status, COUNT(*) AS count
       FROM "background_jobs" WHERE "userId" = ?
       GROUP BY status ORDER BY count DESC`,
      [userId],
      'ledgers.jobsByStatus',
    ),
    mainRows<{ type: string; count: number }>(
      `SELECT "type" AS type, COUNT(*) AS count
       FROM "background_jobs" WHERE "userId" = ?
       GROUP BY type ORDER BY count DESC`,
      [userId],
      'ledgers.jobsByType',
    ),
    mainRows<{ type: string; count: number; lastError: string | null }>(
      // A job that gave up is DEAD, and one that failed is FAILED: both are
      // trouble. SQLite takes a bare column beside a lone MAX() from the row
      // that holds the maximum, so `lastError` is the newest error of the
      // type, not the alphabetically greatest.
      `SELECT "type" AS type, COUNT(*) AS count, "lastError" AS lastError, MAX("updatedAt") AS newest
       FROM "background_jobs"
       WHERE "userId" = ? AND "status" IN ('FAILED', 'DEAD')
       GROUP BY type ORDER BY count DESC`,
      [userId],
      'ledgers.failedJobs',
    ),
    mainRow<{ n: number }>(
      `SELECT COUNT(*) AS n FROM "background_jobs"
       WHERE "userId" = ? AND "status" IN ('FAILED', 'DEAD') AND "attempts" >= "maxAttempts"`,
      [userId],
      'ledgers.exhaustedJobs',
    ),
    mainRow<{ scheduledAt: string | null }>(
      `SELECT MIN("scheduledAt") AS scheduledAt FROM "background_jobs"
       WHERE "userId" = ? AND "status" = 'PENDING'`,
      [userId],
      'ledgers.oldestPendingJob',
    ),
  ]);

  return {
    byStatus: byStatus.map(r => ({ status: r.status, count: num(r.count) })),
    byType: byType.map(r => ({ type: r.type, count: num(r.count) })),
    failed: failed.map(r => ({
      type: r.type,
      count: num(r.count),
      // Truncated: an error string can be a whole stack trace, and the report
      // is meant to be shareable.
      lastError: r.lastError ? r.lastError.slice(0, 200) : null,
    })),
    attemptsExhausted: num(exhausted?.n),
    oldestPendingScheduledAt: oldestPending?.scheduledAt ?? null,
  };
}

/**
 * The embedding pipeline: what is indexed, what failed, and whether the
 * vectors on disk match the profile that would be used to query them.
 *
 * Stored width is read from the self-describing BLOB header (0xEB = int8
 * quantized, everything else is a legacy float32 buffer), not by decoding
 * every vector.
 */
export async function collectEmbeddingPipeline(userId: string): Promise<EmbeddingPipelineInfo> {
  const [
    statusRows,
    chunkRow,
    helpRow,
    memoryDims,
    chunkDims,
    activeProfile,
    helpChunkRow,
    helpDocDims,
    helpChunkDims,
    tfidfRow,
  ] = await Promise.all([
    mainRows<{ entityType: string; status: string; count: number }>(
      `SELECT "entityType" AS entityType, COALESCE("status", 'PENDING') AS status, COUNT(*) AS count
       FROM "embedding_status" WHERE "userId" = ?
       GROUP BY entityType, status ORDER BY entityType, count DESC`,
      [userId],
      'ledgers.embeddingStatus',
    ),
    mainRow<{ total: number; unembedded: number }>(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN "embedding" IS NULL THEN 1 ELSE 0 END) AS unembedded
       FROM "conversation_chunks"`,
      [],
      'ledgers.conversationChunks',
    ),
    mainRow<{ total: number; unembedded: number }>(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN "embedding" IS NULL THEN 1 ELSE 0 END) AS unembedded
       FROM "help_docs"`,
      [],
      'ledgers.helpDocs',
    ),
    embeddingWidths('memories'),
    embeddingWidths('conversation_chunks'),
    getRepositories().embeddingProfiles.findDefault(),
    mainRow<{ total: number; unembedded: number }>(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN "embedding" IS NULL THEN 1 ELSE 0 END) AS unembedded
       FROM "help_doc_chunks"`,
      [],
      'ledgers.helpDocChunks',
    ),
    embeddingWidths('help_docs'),
    embeddingWidths('help_doc_chunks'),
    mainRow<{ count: number; largest: number }>(
      `SELECT COUNT(*) AS count, COALESCE(MAX("vocabularySize"), 0) AS largest
       FROM "tfidf_vocabularies"`,
      [],
      'ledgers.tfidfVocabularies',
    ),
  ]);

  const activeDims = activeProfile?.truncateToDimensions ?? activeProfile?.dimensions ?? null;
  const storedDimensions = [...memoryDims, ...chunkDims, ...helpDocDims, ...helpChunkDims];
  const dimensionMismatch =
    activeDims !== null && storedDimensions.some(d => d.dimensions !== activeDims);

  // `EmbeddingStatusEnum` only holds PENDING / EMBEDDED / FAILED — the old
  // 'PERMANENTLY_FAILED' filter matched nothing and the cell was structurally
  // always 0. FAILED is a failure that will come back, or the last attempt of
  // one that may not, such as a timeout; the stored error tells them apart
  // (`embeddingFailureKind`). This counts both.
  const failed = statusRows
    .filter(r => r.status === 'FAILED')
    .reduce((sum, r) => sum + num(r.count), 0);

  return {
    statusByEntityType: statusRows.map(r => ({
      entityType: r.entityType,
      status: r.status,
      count: num(r.count),
    })),
    failed,
    conversationChunks: { total: num(chunkRow?.total), unembedded: num(chunkRow?.unembedded) },
    helpDocs: { total: num(helpRow?.total), unembedded: num(helpRow?.unembedded) },
    helpDocChunks: {
      total: num(helpChunkRow?.total),
      unembedded: num(helpChunkRow?.unembedded),
    },
    tfidfVocabularies: { count: num(tfidfRow?.count), largestVocabulary: num(tfidfRow?.largest) },
    storedDimensions,
    activeProfileDimensions: activeDims,
    dimensionMismatch,
  };
}

/** Distinct stored vector widths in a table, read from the BLOB header ({@link EMBEDDING_WIDTH_SQL}). */
async function embeddingWidths(
  table: string,
): Promise<Array<{ table: string; dimensions: number; vectors: number }>> {
  const rows = await mainRows<{ dimensions: number; vectors: number }>(
    `SELECT ${EMBEDDING_WIDTH_SQL} AS dimensions,
            COUNT(*) AS vectors
     FROM "${table}"
     WHERE "embedding" IS NOT NULL
     GROUP BY dimensions
     ORDER BY vectors DESC`,
    [],
    `ledgers.embeddingWidths:${table}`,
  );
  return rows.map(r => ({ table, dimensions: num(r.dimensions), vectors: num(r.vectors) }));
}

/** Ariel's terminal sessions. */
export async function collectTerminal(): Promise<TerminalInfo> {
  const [row, shells] = await Promise.all([
    mainRow<{ total: number; live: number; nonZero: number }>(
      `SELECT COUNT(*)                                                            AS total,
              SUM(CASE WHEN "exitedAt" IS NULL THEN 1 ELSE 0 END)                 AS live,
              SUM(CASE WHEN "exitCode" IS NOT NULL AND "exitCode" != 0 THEN 1 ELSE 0 END) AS nonZero
       FROM "terminal_sessions"`,
      [],
      'ledgers.terminalSessions',
    ),
    mainRows<{ shell: string }>(
      `SELECT DISTINCT "shell" AS shell FROM "terminal_sessions" ORDER BY shell`,
      [],
      'ledgers.terminalShells',
    ),
  ]);

  return {
    totalSessions: num(row?.total),
    liveSessions: num(row?.live),
    nonZeroExits: num(row?.nonZero),
    distinctShells: shells.map(s => s.shell).filter(Boolean),
  };
}

/** How many folders the stored-files ledger lists (the largest by size). */
export const STORED_FILE_FOLDER_LIMIT = 25;

/**
 * The stored-files ledger: every file Quilltap filed in a store for the user
 * (uploads, generated pictures, imports, saved Almanacks), counted from the
 * links that carry link meta (refactor 4.17 Phase 8 part 2; the `files` table
 * this section used to count is no longer written). Documents a character or
 * the operator wrote, and files indexed from a folder, carry no meta and are
 * counted under The Scriptorium instead. A file filed in two places (an
 * album keep) counts twice, as it shows twice. Folders are a store's
 * top-level folders, named `<store>/<folder>` (deeper folders can carry an
 * item's name, which the report keeps out), the largest
 * {@link STORED_FILE_FOLDER_LIMIT} by size; generated pictures are
 * grouped by the model recorded in their meta. One mount-index read.
 */
export async function collectStorageStats(_userId: string): Promise<StorageStats> {
  const rows = mountRows<{ storeName: string | null; relativePath: string; size: number; source: string; generationModel: string | null }>(
    `SELECT p."name"           AS storeName,
            l."relativePath"   AS relativePath,
            COALESCE(f."fileSizeBytes", 0) AS size,
            m."source"         AS source,
            m."generationModel" AS generationModel
       FROM "doc_mount_link_meta" m
       JOIN "doc_mount_file_links" l ON l."id" = m."linkId"
       JOIN "doc_mount_files" f ON f."id" = l."fileId"
       LEFT JOIN "doc_mount_points" p ON p."id" = l."mountPointId"`,
    [],
    'ledgers.storedFiles',
  );

  let totalSize = 0;
  const folders = new Map<string, FolderStats>();
  const byModel = new Map<string, { generationModel: string; count: number; bytes: number }>();
  for (const row of rows) {
    const size = num(row.size);
    totalSize += size;
    // The top-level folder only: deeper folders are often named after a
    // wardrobe item, an Inventory object or an Atlas entry, which the report
    // never prints.
    const slash = row.relativePath.indexOf('/');
    const folder = slash > 0 ? row.relativePath.slice(0, slash) : '';
    const path = `${row.storeName ?? '(unnamed store)'}/${folder}`;
    const entry = folders.get(path) ?? { path, fileCount: 0, totalSize: 0 };
    entry.fileCount += 1;
    entry.totalSize += size;
    folders.set(path, entry);
    if (row.source === 'GENERATED' && row.generationModel) {
      const model = byModel.get(row.generationModel) ?? { generationModel: row.generationModel, count: 0, bytes: 0 };
      model.count += 1;
      model.bytes += size;
      byModel.set(row.generationModel, model);
    }
  }

  const allFolders = Array.from(folders.values()).sort((a, b) => b.totalSize - a.totalSize || a.path.localeCompare(b.path));
  moduleLogger.debug('Collected the stored-files ledger', {
    files: rows.length,
    folders: allFolders.length,
    models: byModel.size,
  });
  return {
    totalFiles: rows.length,
    totalSize,
    folders: allFolders.slice(0, STORED_FILE_FOLDER_LIMIT),
    folderCount: allFolders.length,
    generatedImagesByModel: Array.from(byModel.values()).sort((a, b) => b.count - a.count || a.generationModel.localeCompare(b.generationModel)),
  };
}
