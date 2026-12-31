/**
 * The Almanack — report data model.
 *
 * One interface per section, gathered into {@link AlmanackReportData}. The
 * renderer (`render.ts`) is a pure function of this object, which is what makes
 * the markdown snapshot test possible.
 *
 * @module lib/tools/almanack/types
 */

import type { InstanceSettingKey } from '@/lib/instance-settings/keys';
import type { UsageTally } from '@/lib/llm/profile-usage';
import type { HeldLoopRecord } from '@/lib/process/event-loop-delay';


// ============================================================================
// Phase 1 — Taking the measure of the premises
// ============================================================================

export interface RuntimeEnvironmentInfo {
  nodeVersion: string;
  platform: string;
  arch: string;
  osType: string;
  osRelease: string;
  totalMemoryBytes: number;
  freeMemoryBytes: number;
  runtimeType: 'docker' | 'electron' | 'node';
  electronShellVersion: string | null;
  shellCapabilities: string[];
  uptimeSeconds: number;
  dataDirectory: string;
  timezone: string;
}

/**
 * The server process itself: where it listens, whether its job child is up,
 * and the SQLite library it was built against.
 */
export interface ServerInfo {
  /** The address the HTTP server binds, as `resolveBindAddress` decided it. */
  bindAddress: string;
  /** Which setting chose the address. */
  bindSource: 'QUILLTAP_HOST' | 'HOSTNAME' | 'default';
  /** True when only this machine can reach the server. */
  loopbackOnly: boolean;
  /** Null when `PORT` is set to something that is not a port. */
  port: number | null;
  /** The forked process that runs background jobs. */
  jobChild: { running: boolean; crashed: boolean; inFlight: number };
  /** Browser tabs holding the live-update socket open right now. */
  liveConnections: number;
  /** `sqlite_version()` of the encrypted driver; null when it could not be asked. */
  sqliteVersion: string | null;
  /** The longest hold of the server's one thread, and the longest wait, since its background services started. */
  heldLoop: HeldLoopRecord;
}

/** One database's on-disk footprint. */
export interface DatabaseSizeInfo {
  label: string;
  sizeBytes: number;
  /** False when the file isn't there (fresh install, or the DB never opened). */
  present: boolean;
}

export interface DatabaseSecurityInfo {
  passphraseProtected: boolean;
  /** Main, LLM logs, and mount index — three rows since 4.9. */
  databases: DatabaseSizeInfo[];
  highestAppVersion: string | null;
}

export interface BackupInfo {
  label: string;
  count: number;
  newestDate: string | null;
  oldestDate: string | null;
  totalSizeBytes: number;
}

export interface MigrationStateInfo {
  appliedCount: number;
  lastMigrationId: string | null;
  lastMigrationAt: string | null;
  lastMigrationVersion: string | null;
}

// ============================================================================
// Phase 2 — Cataloguing the machinery
// ============================================================================

export interface PluginInfo {
  name: string;
  title: string;
  version: string;
  capabilities: string[];
  enabled: boolean;
  /** Installed from npm into the data dir, vs shipped in the app bundle. */
  installedFromNpm: boolean;
}

export interface PluginBreakdown {
  enabled: PluginInfo[];
  disabled: PluginInfo[];
  /** Count of plugins declaring each capability kind (provider / theme / tool / …). */
  byCapability: Array<{ capability: string; count: number }>;
  npmInstalled: number;
  bundled: number;
  pluginConfigRows: number;
  characterPluginDataRows: number;
  /** The plugin contract this build loads, and the SDK version that defines it. */
  hostContract: number;
  sdkVersion: string;
  /** Plugins the last scan found and would not load, with the reason (truncated). */
  refused: Array<{ plugin: string; reason: string }>;
  /**
   * Plugins that are switched on but whose module the last load could not take,
   * with the reason (truncated). They are in `enabled` as well.
   */
  failedToLoad: Array<{ plugin: string; reason: string }>;
}

export interface ProviderInfo {
  name: string;
  displayName: string;
  configured: boolean;
  capabilities: {
    chat: boolean;
    imageGeneration: boolean;
    embeddings: boolean;
    webSearch: boolean;
  };
  requiresApiKey: boolean;
  requiresBaseUrl: boolean;
}

export interface ModelInfo {
  provider: string;
  models: string[];
  error?: string;
}

/** Freshness of the `provider_models` discovery cache, per provider. */
export interface ProviderModelCacheRow {
  provider: string;
  total: number;
  chat: number;
  image: number;
  embedding: number;
  newestUpdatedAt: string | null;
}

export interface ApiKeyUsageRow {
  provider: string;
  total: number;
  active: number;
  neverUsed: number;
  lastUsed: string | null;
}

export interface ImageProviderInfo {
  provider: string;
  displayName: string;
  models: string[];
}

export interface EmbeddingProviderInfo {
  provider: string;
  displayName: string;
  models: string[];
}

/** One installed web-search backend, and whether it could run a search right now. */
export interface WebSearchProviderRow {
  displayName: string;
  requiresApiKey: boolean;
  /** True when the provider needs no key or an active key is stored for it. */
  ready: boolean;
}

export interface WebSearchInfo {
  providers: WebSearchProviderRow[];
  /** The provider a search would run on: the first ready one, in registry order. */
  active: string | null;
  /** The legacy `SERPER_API_KEY` environment variable is set (used only when no provider is installed). */
  legacySerperEnv: boolean;
}

export interface MCPServersInfo {
  configured: number;
  enabled: number;
  serverNames: string[];
  autoReconnect: boolean;
  maxReconnectAttempts: number;
}

export interface ThemeListItem {
  name: string;
  version: string;
  source: string;
  /** How many canonical icons this theme overrides. */
  iconOverrides: number;
  /** Overrides naming something that is not a canonical `IconName` — dead weight. */
  unknownIconOverrides: number;
}

export interface ThemeReportInfo {
  activeThemeId: string | null;
  /** Null when the preferences could not be read; which theme is worn is then not known either. */
  colorMode: string | null;
  stats: { total: number; withDarkMode: number; refused: number; errors: number };
  themes: ThemeListItem[];
  themesWithIcons: number;
  totalIconOverrides: number;
  totalUnknownIconOverrides: number;
}

// ============================================================================
// Phase 3 — Auditing the ledgers (main DB)
// ============================================================================

export interface EnhancedDatabaseStats {
  characters: number;
  favoriteCharacters: number;
  chats: number;
  memories: number;
  tags: number;
  projects: number;
  groups: number;
  connectionProfiles: {
    total: number;
    webSearchEnabled: number;
    toolUseEnabled: number;
    /** `isDangerousCompatible` — the UI calls these "Uncensored". */
    dangerousCompatible: number;
    /** Flagged as cheap (candidates for background work). */
    cheap: number;
    /** With a named fallback profile, or tier fallback allowed. */
    withFallback: number;
    /** On the Courier (manual / clipboard) transport. */
    courier: number;
  };
  imageProfiles: number;
  embeddingProfiles: number;
  promptTemplates: { total: number; builtIn: number; custom: number };
  roleplayTemplates: { total: number; builtIn: number; custom: number };
}

export interface ChatBreakdownInfo {
  byType: Array<{ chatType: string; count: number }>;
  /** Participant-count histogram: how many chats have N participants. */
  participantHistogram: Array<{ participants: number; chats: number }>;
  pausedChats: number;
  documentModeChats: number;
  chatDocumentRows: number;
  multiDocumentChats: number;
  chatsWithEquippedOutfit: number;
  pendingOutfitNotificationChats: number;
  narrativeTimelineChats: number;
  chatsWithNonEmptyState: number;
  /** The Concierge's per-chat mode; a chat never set reads as `unset`. */
  byConciergeMode: Array<{ mode: string; count: number }>;
  /** Chats whose mode the Concierge changed itself (refusals or the classifier). */
  conciergeSwitchedChats: number;
  /** How the Salon picks the next speaker; a chat never set reads as `default`. */
  byTurnMode: Array<{ turnMode: string; count: number }>;
  inProjects: number;
  withScenario: number;
  withEquippedInventory: number;
  impersonatingChats: number;
  withDisabledTools: number;
  crossVaultReadChats: number;
}

/** Row counts of the per-chat side tables — the Salon's paper trail. */
export interface SalonRecordsInfo {
  storytellerRounds: { total: number; open: number };
  informs: { total: number; pending: number; permanent: number };
  annotations: number;
  outfitHistoryEntries: number;
  wearLedger: { rows: number; totalWears: number };
  avatarTimelineEntries: number;
  disguiseTimeline: { entries: number; chats: number };
  heldMail: number;
  extractionCursors: number;
}

/** Running histories and scene closes (4.19): what was filed, and what awaits review. */
export interface HistoryRecordsInfo {
  histories: {
    total: number;
    byOwnerKind: Array<{ ownerKind: string; count: number }>;
    /** Histories whose daily sweep is switched on. */
    sweepEnabled: number;
    /** The most recent sweep of any history. */
    lastSweptAt: string | null;
  };
  /** Dated entries filed into a history, by the sweep or by a scene close. */
  entries: {
    total: number;
    fromSweeps: number;
    fromCloses: number;
    unreviewed: number;
    discarded: number;
  };
  /** Proposed rewrites of a history's standing facts. */
  standingProposals: { total: number; pending: number };
  sweepCursors: number;
  sceneCloses: { filed: number; dismissed: number; chats: number };
  /** Memories a scene close wrote to its witnesses. */
  memoriesFromSceneCloses: number;
}

export interface AutonomousRoomInfo {
  total: number;
  byRunState: Array<{ runState: string; count: number }>;
  scheduled: number;
  overdue: number;
  withTurnBudget: number;
  withTokenBudget: number;
  withWallClockBudget: number;
  withSpendCap: number;
  destructiveToolsAllowed: number;
  byVisibility: Array<{ visibility: string; count: number }>;
}

export interface MemoryBreakdownInfo {
  total: number;
  byKind: Array<{ kind: string; count: number }>;
  bySource: Array<{ source: string; count: number }>;
  byWitnessedContext: Array<{ witnessedContext: string; count: number }>;
  withOccurredAt: number;
  withNarrativeTime: number;
  withEntities: number;
  withEmbedding: number;
  reinforcedTotal: number;
  maxReinforcementCount: number;
  charactersWithMemories: number;
  /** Cold tier: rows a digest replaced, kept for provenance and no longer recalled. */
  cold: number;
  /** Digests: rows that fold other memories (`consolidatedFrom` non-empty). */
  digests: number;
  /** Operator-marked standing facts. */
  keystones: number;
  /** Memories one character holds about another. */
  aboutOthers: number;
  withRelatedLinks: number;
}

export interface CharacterBreakdownInfo {
  total: number;
  vaultLinked: number;
  vaultless: number;
  npcs: number;
  userControlled: number;
  carinaAnswerers: number;
  systemTransparent: number;
  canDressThemselves: number;
  canCreateOutfits: number;
  canManageInventory: number;
  canEditMemories: number;
  coreWhisperOverrides: number;
  archived: number;
  withDefaultPartner: number;
}

/** The feature dials, as configured. */
export interface FeatureConfigInfo {
  /** True when the preferences could not be read: nothing below is theirs. */
  unread: boolean;
  /** The Concierge's own settings (`conciergeSettings`), with profile ids reduced to "is one set?". */
  concierge: {
    enabled: boolean;
    newChatsStartAs: string;
    /** 0 = never. */
    autoSwitchAfterRefusals: number;
    display: { mode: string; showWarningBadges: boolean };
    /** Whether each uncensored-desk profile is pinned (false = auto-detect / none). */
    desk: {
      textProfileSet: boolean;
      imageProfileSet: boolean;
      visionProfileSet: boolean;
      imagePromptProfileSet: boolean;
    };
    preScreen: {
      enabled: boolean;
      threshold: number;
      scanTextChat: boolean;
      scanImagePrompts: boolean;
      scanImageGeneration: boolean;
      customClassificationPrompt: boolean;
    };
    summaryClassification: boolean;
  };
  /** How background work picks its model (ids reduced to "is one set?"). */
  cheapLLM: {
    strategy: string;
    defaultProfileSet: boolean;
    fallbackToLocal: boolean;
    allowCheapFallback: boolean;
    outfitSelectionProfileSet: boolean;
  };
  contextCompression: {
    enabled: boolean;
    windowSize: number;
    compressionTargetTokens: number;
    systemPromptTargetTokens: number;
    projectContextReinjectInterval: number;
  };
  agentMode: { maxTurns: number; defaultEnabled: boolean };
  storyBackgrounds: { enabled: boolean; hasDefaultImageProfile: boolean };
  wardrobeImages: { hasDesignatedImageProfile: boolean; generateFromTools: boolean };
  dynamicBackgrounds: { enabled: boolean; allowUncensored: boolean; refreshMinutes: number };
  timestamps: { mode: string; format: string; autoPrepend: boolean; useFictionalTime: boolean };
  autoLock: { enabled: boolean; idleMinutes: number };
  memoryCascade: { onMessageDelete: string; onSwipeRegenerate: string };
  autoDetectRng: boolean;
  customTools: boolean;
  customToolTriggers: boolean;
  customToolIntervention: boolean;
  avatarDisplay: { mode: string; style: string };
  coreWhisper: {
    enabled: boolean;
    interval: number;
    silenceThreshold: number;
    packetTokenBudget: number;
    fireOnContextTransition: boolean;
  };
  thinkingDisplay: { defaultVisible: boolean; defaultCollapsed: boolean };
  answerConfirmation: { enabled: boolean };
  autonomousRoomDefaults: {
    dailyTokenBudget: number | null;
    defaultFreshnessWindowMs: number;
    visibilityDefault: string;
    destructiveToolPolicy: string;
  };
  textReplacements: { enabled: boolean; rules: number; enabledRules: number };
  composerSpellcheck: boolean;
  composer: {
    compositionModeDefault: boolean;
    emoji: boolean;
    unicode: boolean;
    slashCommands: boolean;
    docReferences: boolean;
  };
  smartTypography: {
    displayQuotes: boolean;
    dashes: boolean;
    ellipsis: boolean;
    punctuationWarnings: boolean;
  };
  tokenDisplay: {
    perMessageTokens: boolean;
    perMessageCost: boolean;
    chatTotals: boolean;
  };
  defaultRoleplayTemplateSet: boolean;
  timezoneSet: boolean;
  impersonationVoiceMode: 'off' | 'ask' | 'always';
  autoScrollOnResponseComplete: boolean;
  imageDescriptionProfileConfigured: boolean;
  uncensoredVisionProfileConfigured: boolean;
}

export interface InstanceSettingsInfo {
  /** The settings that could not be read, or are damaged: what stands for them below is not theirs. */
  unreadSettings: InstanceSettingKey[];
  /** Null when the setting could not be read; the sweeps then do nothing. */
  staleChatDays: number | null;
  /** Null when `staleChatDays` is, or when the count failed. */
  chatsEligibleForNextSweep: number | null;
  maxConcurrentJobs: number;
  memoryRecall: {
    scopePolicy: string;
    expandRelated: boolean;
    perTurnConversationSummaries: boolean;
  };
  memoryExtractionLimits: {
    enabled: boolean;
    maxPerHour: number;
    softStartFraction: number;
    softFloor: number;
  };
  memoryMaintenance: {
    enabled: boolean;
    perCharacterCap: number;
    capOverrides: number;
    phases: { foldNearDuplicates: boolean; demote: boolean; retire: boolean };
  };
  memoryConsolidation: {
    enabled: boolean;
    profilePinned: boolean;
    watermark: number;
    matureAfterDays: number;
    /** null = cold rows are kept forever. */
    coldRetentionDays: number | null;
  };
  memoryExtractionMode: { otherPass: string };
  brahmaConsole: { maxAgentTurns: number; inlineProfileSet: boolean };
  calliope: { maxAgentTurns: number; profilePinned: boolean };
  /** The running history's instance-wide settings; `recentEntries` 0 = the recap list is off. */
  history: { profilePinned: boolean; standingFactsCapWords: number; recentEntries: number };
  /** Model calls the character generators make at once. */
  characterGenerationParallelCalls: number;
  /** Calls a chat makes at once where they do not read one another's answers. */
  chatParallelCalls: number;
  /** The instance-wide search provider; null = automatic (the first ready one). */
  webSearchProvider: string | null;
  /** Days a line of the Log is kept; 0 = every line is kept. */
  characterLogRetentionDays: number;
  /** A count only — the phrases themselves are never printed. */
  tabooPhrases: number;
  lastMaintenanceSweepAt: string | null;
}

export interface BackgroundJobInfo {
  byStatus: Array<{ status: string; count: number }>;
  byType: Array<{ type: string; count: number }>;
  failed: Array<{ type: string; count: number; lastError: string | null }>;
  attemptsExhausted: number;
  oldestPendingScheduledAt: string | null;
}

export interface EmbeddingPipelineInfo {
  statusByEntityType: Array<{
    entityType: string;
    status: string;
    count: number;
  }>;
  /** FAILED rows: a text that cannot be embedded, or one whose every attempt failed. The latter may still be embedded later. */
  failed: number;
  conversationChunks: { total: number; unembedded: number };
  helpDocs: { total: number; unembedded: number };
  helpDocChunks: { total: number; unembedded: number };
  /** Fitted TF-IDF vocabularies (the built-in embedding profile's lexical index). */
  tfidfVocabularies: { count: number; largestVocabulary: number };
  /** Distinct stored vector widths, decoded from the self-describing BLOB header. */
  storedDimensions: Array<{ table: string; dimensions: number; vectors: number }>;
  activeProfileDimensions: number | null;
  dimensionMismatch: boolean;
}

export interface TerminalInfo {
  totalSessions: number;
  liveSessions: number;
  nonZeroExits: number;
  distinctShells: string[];
}

export interface FolderStats {
  path: string;
  fileCount: number;
  totalSize: number;
}

/** The stored-files ledger: the files Quilltap filed in stores (links with meta). */
export interface StorageStats {
  totalFiles: number;
  totalSize: number;
  /** The largest top-level folders by size, each named `<store>/<folder>`. */
  folders: FolderStats[];
  /** How many folders there are in all (the list is capped). */
  folderCount: number;
  generatedImagesByModel: Array<{ generationModel: string; count: number; bytes: number }>;
}

export interface ChatStatsInfo {
  totalEstimatedCostUSD: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalMessages: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  agentModeChats: number;
  dangerousChats: number;
}

// ============================================================================
// Phase 4 — Touring the Scriptorium (mount index DB)
// ============================================================================

export interface MountPointSummaryRow {
  mountType: string;
  storeType: string;
  count: number;
  enabled: number;
  fileCount: number;
  chunkCount: number;
  totalSizeBytes: number;
}

export interface WellKnownMountInfo {
  label: string;
  settingKey: string;
  mountPointId: string | null;
  name: string | null;
  resolved: boolean;
}

/** A path of a database-backed store that is a file and a folder at once. */
export interface SharedPathRow {
  store: string;
  /** The file's path. */
  path: string;
  /** How many files lie below it. */
  filesBelow: number;
}

export interface ScriptoriumInfo {
  available: boolean;
  mountPoints: {
    total: number;
    enabled: number;
    byKind: MountPointSummaryRow[];
    scanErrors: number;
    conversionErrors: number;
    scanStatuses: Array<{ status: string; count: number }>;
    conversionStatuses: Array<{ status: string; count: number }>;
    wellKnown: WellKnownMountInfo[];
    /** Null when it could not be found out. */
    sharedPaths: SharedPathRow[] | null;
  };
  content: {
    fileRows: number;
    linkRows: number;
    documentRows: number;
    documentTextBytes: number;
    blobRows: number;
    blobBytes: number;
    blobsByMimeType: Array<{ storedMimeType: string; count: number; bytes: number }>;
    chunkRows: number;
    unembeddedChunks: number;
    chunkTokens: number;
    /** Distinct stored vector widths of the document chunks. */
    chunkDimensions: Array<{ dimensions: number; vectors: number }>;
  };
  links: {
    /** links ÷ files — how much the content-addressed store is deduping. */
    dedupRatio: number;
    hardLinkGroups: number;
    hardLinkedLinks: number;
    extractionErrors: number;
    conversionErrors: number;
    policyEmbedDenied: number;
    policyCharacterReadDenied: number;
    policyCharacterWriteDenied: number;
  };
  characterVaults: {
    total: number;
    withKeystone: number;
    missingKeystone: number;
    /**
     * Vaults whose `properties.json` is present but invalid, as the last boot
     * heal found them (left untouched; repaired by the operator).
     */
    invalidKeystone: Array<{ characterId: string; name: string; detail: string }>;
    withMetadata: number;
  };
  wardrobe: Array<{ tier: string; items: number; archived: number }>;
  /** The other item families, one file per entry, by tier. */
  itemFamilies: Array<{ tier: string; inventory: number; atlas: number; disguises: number }>;
  /** What else the vaults and official stores hold, by folder. */
  vaultContents: {
    systemPrompts: number;
    subprompts: number;
    conversationSummaries: number;
    commonplaceDigests: number;
    groupKnowledge: number;
    themeDrafts: number;
  };
  customTools: {
    total: number;
    byStore: Array<{ store: string; count: number }>;
    withPresets: number;
    presetFiles: number;
    withLlmConsult: number;
    withEffects: number;
    metadataGated: number;
    parseFailures: number;
    parseFailureDetail: Array<{ store: string; path: string; reason: string }>;
  };
  postOffice: {
    letters: number;
    unannounced: number;
    mailboxes: number;
  };
  photos: {
    characterVaultPhotos: number;
    characterVaultBytes: number;
    userGalleryPhotos: number;
    userGalleryBytes: number;
  };
  /** `archived` counts the subset of `count` carrying `archived: true`. */
  scenarios: Array<{ tier: string; count: number; archived: number }>;
  stateCascade: {
    chatsWithState: number;
    projectsWithState: number;
    groupsWithState: number;
    generalStatePresent: boolean;
  };
}

/**
 * What a content problem is about. Each kind has exactly one detector, owned
 * by the code that acts on the content (see `phase4-content-problems.ts`).
 */
export type ContentProblemKind =
  | 'state-json-unparseable'
  | 'state-json-not-object'
  | 'wardrobe-slug-clash'
  | 'wardrobe-duplicate-id'
  | 'wardrobe-file-without-types'
  | 'core-packet-over-budget';

export interface ContentProblemRow {
  kind: ContentProblemKind;
  /** The store's name (or `(unnamed store)`). */
  store: string;
  /** The file's path relative to the store root, or the item/character it is about. */
  subject: string;
  /** Facts particular to this finding (a parse error, a slug, a token count); may be empty. */
  detail: string;
}

/**
 * Content the application reads past with a warning in the log: listed here so
 * the user can find and fix it. Read-only — the check never rewrites anything.
 */
export interface ContentProblemsInfo {
  /** False when the mount index could not be reached, so nothing was checked. */
  checked: boolean;
  problems: ContentProblemRow[];
  /** Checks (or stores within a check) that failed and so may be missing findings. */
  failedChecks: string[];
}

// ============================================================================
// Phase 5 — Assembling the dramatis personae
// ============================================================================

export interface TopCharacterRow {
  name: string;
  chats: number;
  memories: number;
  /** Vault size as of that store's last scan; content-addressed bytes may be shared. */
  storageBytes: number;
}

export interface ProjectRow {
  name: string;
  linkedStores: number;
  chats: number;
  files: number;
  documents: number;
  hasState: boolean;
}

export interface GroupRow {
  name: string;
  members: string[];
  linkedStores: number;
  hasOfficialStore: boolean;
}

export interface PersonaeInfo {
  topCharacters: TopCharacterRow[];
  /** Whether participants with `status: 'removed'` were counted (see §9.1). */
  countsRemovedParticipants: boolean;
  projects: ProjectRow[];
  groups: GroupRow[];
}

// ============================================================================
// Phase 6 — Reading the wire records (llm-logs DB)
// ============================================================================

export interface WireTypeRow {
  type: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  measuredRequests: number;
  avgDurationMs: number | null;
  failures: number;
}

export interface ProfileLifetimeRow {
  id: string;
  name: string;
  provider: string;
  modelName: string;
  /** The profile's two usage ledgers (`lib/llm/profile-usage.ts`). */
  chat: UsageTally;
  automatic: UsageTally;
}

export interface ProfileWindowRow {
  label: string;
  provider: string;
  modelName: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  measuredRequests: number;
  avgDurationMs: number | null;
  medianDurationMs: number | null;
  failures: number;
}

export interface CacheRow {
  label: string;
  rowsWithCacheUsage: number;
  rowsWithCacheRead: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  uncachedPromptTokens: number;
  requestHitRatio: number;
  tokenHitRatio: number;
}

/**
 * The wire records. A figure or table that is `null` is one whose own query
 * failed (a damaged page, a row with malformed JSON) in a database that could
 * otherwise be read; `0` and `[]` mean there really is nothing.
 */
export interface WireRecordsInfo {
  /**
   * False when the LLM-logs database could not be read. Every figure here but
   * `connectionProfileLifetime` (kept in the main database) then means nothing.
   */
  available: boolean;
  totalEntries: number;
  /** Lines in The Log (`log_entries`), which shares this database and its retention. */
  logEntries: number | null;
  tokenUsage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  /** Null, with `retentionDays`, when the setting could not be read or is damaged. */
  loggingEnabled: boolean | null;
  retentionDays: number | null;
  /**
   * False when the 4.9 attribution columns aren't present, null when the check
   * for them failed. Joins are approximate either way.
   */
  exactProfileAttribution: boolean | null;
  byType: WireTypeRow[] | null;
  connectionProfileLifetime: ProfileLifetimeRow[];
  connectionProfileWindow: ProfileWindowRow[] | null;
  /** False when the medians' own query failed, so every median in the table above is missing. */
  connectionMediansRead: boolean;
  imageProfileWindow: ProfileWindowRow[] | null;
  /** As `connectionMediansRead`, for the image profiles. */
  imageMediansRead: boolean;
  cacheByProvider: CacheRow[] | null;
  /** Also null when `exactProfileAttribution` is: which profile a row belongs to is then unknown. */
  cacheByProfile: CacheRow[] | null;
}

// ============================================================================
// Cost configuration (the designated background workers)
// ============================================================================

export interface DesignatedProfileInfo {
  provider?: string;
  model?: string;
  profileName?: string;
}

// ============================================================================
// The whole volume
// ============================================================================

export interface AlmanackReportData {
  version: string;
  nodeEnv: string;
  generatedAt: string;

  // Phase 1
  runtimeEnvironment: RuntimeEnvironmentInfo;
  server: ServerInfo;
  databaseSecurity: DatabaseSecurityInfo;
  backupStatus: BackupInfo[];
  migrationState: MigrationStateInfo;

  // Phase 2
  plugins: PluginBreakdown;
  apiKeyTypes: string[];
  providers: ProviderInfo[];
  modelsByProvider: ModelInfo[];
  providerModelCache: ProviderModelCacheRow[];
  apiKeyUsage: ApiKeyUsageRow[];
  cheapLLM: DesignatedProfileInfo;
  imagePromptLLM: DesignatedProfileInfo;
  embeddingProvider: DesignatedProfileInfo;
  imageProviders: ImageProviderInfo[];
  embeddingProviders: EmbeddingProviderInfo[];
  webSearch: WebSearchInfo;
  mcpServers: MCPServersInfo;
  themeInfo: ThemeReportInfo;

  // Phase 3
  databaseStats: EnhancedDatabaseStats;
  chatStats: ChatStatsInfo;
  chatBreakdown: ChatBreakdownInfo;
  salonRecords: SalonRecordsInfo;
  historyRecords: HistoryRecordsInfo;
  autonomousRooms: AutonomousRoomInfo;
  memoryBreakdown: MemoryBreakdownInfo;
  characterBreakdown: CharacterBreakdownInfo;
  featureConfig: FeatureConfigInfo;
  instanceSettings: InstanceSettingsInfo;
  backgroundJobs: BackgroundJobInfo;
  embeddingPipeline: EmbeddingPipelineInfo;
  terminal: TerminalInfo;
  storageStats: StorageStats;

  // Phase 4
  scriptorium: ScriptoriumInfo;
  contentProblems: ContentProblemsInfo;

  // Phase 5
  personae: PersonaeInfo;

  // Phase 6
  wireRecords: WireRecordsInfo;
}
