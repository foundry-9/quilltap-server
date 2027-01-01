/**
 * Query-key factory — the single source of truth for TanStack Query cache
 * identity.
 *
 * RULE: components must NEVER pass raw string/array keys to
 * `injectQuery`/`invalidateQueries`. Always go through `queryKeys`. This is what makes
 * targeted, prefix-based invalidation reliable instead of brittle URL string-matching —
 * e.g. `invalidateQueries({ queryKey: queryKeys.characters.all })` invalidates every
 * list and detail under `['characters']`.
 *
 * Convention per entity:
 *   all:    the broadest prefix — invalidate this to refetch everything for the entity.
 *   list:   a (optionally filtered) collection read. Filters are folded into the
 *           key so distinct filter sets cache independently.
 *   detail: a single record by id.
 *   <sub>:  nested sub-resources hang under the parent id so they invalidate with it.
 *
 * This factory starts with the central entities and GROWS PER PHASE as each
 * migration batch moves its reads onto TanStack Query. Add a block when you
 * migrate an entity; do not scatter ad-hoc keys at call sites.
 */

type Filters = Readonly<Record<string, unknown>> | undefined

export const queryKeys = {
  characters: {
    all: ['characters'] as const,
    /** Prefix of every `list(filters)` key: the collection reads, not the per-character ones. */
    lists: ['characters', 'list'] as const,
    list: (filters?: Filters) => ['characters', 'list', filters ?? {}] as const,
    detail: (id: string) => ['characters', 'detail', id] as const,
    prompts: (id: string) => ['characters', id, 'prompts'] as const,
    subprompts: (id: string) => ['characters', id, 'subprompts'] as const,
    photos: (id: string) => ['characters', id, 'photos'] as const,
    /** The character page header's counts, groups and vault summary (`?action=stats`). */
    stats: (id: string) => ['characters', id, 'stats'] as const,
    /** The vault-health report (`?action=vault-health`) the repair card reads. */
    vaultHealth: (id: string) => ['characters', id, 'vault-health'] as const,
    /**
     * Avatar rolls — the plates the avatar configuration cache holds for this
     * character. A separate key from `photos` because they are a separate
     * collection with a separate endpoint, not a filtered view of the album.
     */
    avatarRolls: (id: string) => ['characters', id, 'avatar-rolls'] as const,
    /**
     * One page of the character's conversations (`?action=chats`). The search
     * term and page are in the key, so an older term's slow answer never lands
     * over a newer one.
     */
    chats: (id: string, filters: Filters) => ['characters', id, 'chats', filters ?? {}] as const,
    /** Prefix of every `chats(id, …)` page. */
    chatLists: (id: string) => ['characters', id, 'chats'] as const,
    /** Generated pictures of every wardrobe item the character can reach. */
    wardrobeImages: (id: string) => ['characters', id, 'wardrobe-images'] as const,
    /** What a delete would take with it (`?action=cascade-preview`), read by the delete dialog. */
    cascadePreview: (id: string) => ['characters', id, 'cascade-preview'] as const,
  },
  chats: {
    all: ['chats'] as const,
    /**
     * Prefix of every `list(filters)` key — invalidates the collection reads
     * (all filter variants) without touching per-chat detail/state/background,
     * which open Salon tabs hold live around a possible in-flight stream.
     */
    lists: ['chats', 'list'] as const,
    list: (filters?: Filters) => ['chats', 'list', filters ?? {}] as const,
    detail: (id: string) => ['chats', 'detail', id] as const,
    /**
     * Which of these chat ids exist, and their titles (`?action=existing`): the
     * workspace's dead tabs (#663) and tab titles (#995). Under `lists`, so the
     * `chatLists` topic refreshes it when a chat is retitled.
     */
    existing: (ids: readonly string[]) => ['chats', 'list', 'existing', [...ids].sort()] as const,
    state: (id: string) => ['chats', id, 'state'] as const,
    photoAlbums: (id: string) => ['chats', 'store-choices', 'photo-albums', id] as const,
    /**
     * Prefix of a chat's lists of stores to open or to save into (`photoAlbums`,
     * `accessibleStores`, `groupStores`), whichever chat asked: a store joins or
     * leaves them when it is made, renamed, frozen or unfrozen.
     */
    storeChoices: ['chats', 'store-choices'] as const,
    /** Document stores this chat can reach (`?action=accessible-stores`); `all` = "Look everywhere". */
    accessibleStores: (id: string, all: boolean) => ['chats', 'store-choices', 'accessible-stores', id, all] as const,
    /** Documents lately open, this chat's first (`?action=recent-documents`). */
    recentDocuments: (id: string) => ['chats', id, 'recent-documents'] as const,
    groupStores: (id: string) => ['chats', 'store-choices', 'group-stores', id] as const,
    background: (id: string) => ['chats', id, 'background'] as const,
    /**
     * Every image in one conversation, from `?action=gallery`. Also the source
     * of the sidebar's `Gallery (N)` count — the count and the grid are one
     * answer, which is what stops them disagreeing (bug 129).
     */
    gallery: (id: string) => ['chats', id, 'gallery'] as const,
    /** A chat's scene closes, for the transcript dividers (`?action=scene-closes`). */
    sceneCloses: (id: string) => ['chats', 'scene-closes-all', id] as const,
    /** Prefix of every chat's scene-close list; the `histories` topic refreshes them. */
    sceneClosesAll: ['chats', 'scene-closes-all'] as const,
    /**
     * Pending Inform batches for one conversation, from `?action=informs`.
     * Drives the composer's "Informing …" chips. It rides the `chats` realtime
     * topic (see `lib/realtime/topic-map.ts`), so posting, cancelling and
     * consuming an inform all refresh it without a poll of its own.
     */
    informs: (id: string) => ['chats', id, 'informs'] as const,
    /**
     * The chat's avatar timeline (`?action=avatar-timeline`): each character's
     * dated avatars, so a bubble shows its author as they looked when it was
     * written. Rides the `chats` realtime topic — the avatar job's completion
     * and the timeline's own writer both publish it.
     */
    avatarTimeline: (id: string) => ['chats', id, 'avatar-timeline'] as const,
    /**
     * The chat's disguise ledger (`?action=disguise-ledger`): every wearing,
     * with the disguises' portraits resolved, so the Salon draws each line
     * under the name it was spoken under. Rides the `chats` realtime topic —
     * the ledger's writer publishes it.
     */
    disguiseLedger: (id: string) => ['chats', id, 'disguise-ledger'] as const,
    /**
     * Absent workspace characters named in one conversation, from
     * `?action=absent-mentions`: the message that first names each, and their
     * card. Drives the Salon's name chips; rides the `chats` realtime topic,
     * since a new message is what can add one.
     */
    absentMentions: (id: string) => ['chats', id, 'absent-mentions'] as const,
    /**
     * The chat's token and cost totals, from `?action=cost`. Rides the `chats`
     * realtime topic: a new message is what moves them.
     */
    cost: (id: string) => ['chats', id, 'cost'] as const,
    /**
     * Prefix of every `atlasMentions(...)` key. Kept outside `['chats', id]`
     * so the `atlas` topic can refresh every chat's chips with one prefix.
     */
    atlasMentionLists: ['atlas-mentions'] as const,
    /**
     * Atlas entries of the cast view named in one conversation, from
     * `?action=atlas-mentions`: the message that first names each, and its
     * card. Rides the `chats` topic (a new message) and the `atlas` topic (an
     * edited entry).
     */
    atlasMentions: (id: string) => ['atlas-mentions', id] as const,
    /**
     * The chat's current storyteller round (open, running, or the last closed
     * one for the summary line), from `?action=storyteller-round`.
     */
    storytellerRound: (id: string) => ['chats', id, 'storytellerRound'] as const,
    /**
     * The project a chat belongs to, as the left sidebar reads it to open the
     * Atlas on the chat's project. Deliberately not `detail(id)`: the
     * realtime `chats` topic refetches `detail` on every message, and the
     * Atlas needs only the one field, once.
     */
    project: (id: string) => ['chats', id, 'project'] as const,
    /**
     * Where the chat's scene came from and whether that file has since been
     * revised (`?action=scenario-source`). Rides the `chats` realtime topic,
     * so a scenario change — which posts the Host's announcement — refreshes it.
     */
    scenarioSource: (id: string) => ['chats', id, 'scenario-source'] as const,
    /**
     * An autonomous room's schedule, budgets and run settings
     * (`/api/v1/chats/{id}/autonomous-room`), as the Edit Enclave dialog edits
     * them. Under the chat so a `chats` sweep refreshes it.
     */
    autonomousRoom: (id: string) => ['chats', id, 'autonomous-room'] as const,
  },
  /**
   * Scenario option lists, per tier. Read by the New Chat dialog and the
   * Salon sidebar's in-chat picker; the files behind them live in document
   * stores, so these are cached per scope rather than per chat.
   *
   * `includeArchived` is part of every key: the two lists are different
   * server responses, not one list filtered two ways, so they must not share
   * a cache entry. Prefix invalidation on `scenarios.all` still sweeps both.
   */
  scenarios: {
    all: ['scenarios'] as const,
    general: (includeArchived = false) =>
      ['scenarios', 'general', { includeArchived }] as const,
    project: (projectId: string, includeArchived = false) =>
      ['scenarios', 'project', projectId, { includeArchived }] as const,
    /** Keyed by the comma-joined, sorted character IDs the groups derive from. */
    group: (characterIdsKey: string, includeArchived = false) =>
      ['scenarios', 'group', characterIdsKey, { includeArchived }] as const,
    character: (characterId: string, includeArchived = false) =>
      ['scenarios', 'character', characterId, { includeArchived }] as const,
    /** Every scenario in the instance, by owner (`?action=everywhere`) — no bodies. */
    everywhere: (includeArchived = false) =>
      ['scenarios', 'everywhere', { includeArchived }] as const,
    /** One scenario, body included, by ref (`?action=read`). */
    ref: (mountPointId: string, path: string) =>
      ['scenarios', 'ref', mountPointId, path] as const,
    /**
     * A scenario collection read by its API base path, for a scope with no
     * key of its own above (a group's store, read by its Scenarios card).
     */
    store: (basePath: string, includeArchived = false) =>
      ['scenarios', 'store', basePath, { includeArchived }] as const,
  },
  groups: {
    all: ['groups'] as const,
    list: () => ['groups', 'list'] as const,
    state: (id: string) => ['groups', id, 'state'] as const,
    /** One group's record (`GET /api/v1/groups/{id}`). */
    detail: (id: string) => ['groups', id, 'detail'] as const,
    /** One group's members (`?action=members`). */
    members: (id: string) => ['groups', id, 'members'] as const,
    /** The group's linked stores (`/api/v1/groups/{id}/mount-points`). */
    stores: (id: string) => ['groups', 'stores', id] as const,
    /** Prefix of every group's `stores(id)`. */
    storeLists: ['groups', 'stores'] as const,
    /** Prefix of every `byCharacters(...)` key — invalidate after a group write. */
    byCharactersAll: ['groups', 'by-characters'] as const,
    /** Groups any of these characters belongs to; keyed by comma-joined, sorted ids. */
    byCharacters: (characterIdsKey: string) => ['groups', 'by-characters', characterIdsKey] as const,
  },
  /** Running histories (`?action=history` on a project or a group). */
  histories: {
    all: ['histories'] as const,
    /** One owner's history with the filings that want attention. */
    byOwner: (ownerKind: 'project' | 'group', ownerId: string) => ['histories', ownerKind, ownerId] as const,
  },
  /**
   * What a prospective cast would get if the operator changed nothing
   * (`GET /api/v1/chats?action=casting-defaults`) — the New Chat dialog's
   * shown defaults. Keyed by the cast, which of it the operator plays, the
   * project, the continuation source and the chat type. Its own namespace
   * rather than under `chats`: no chat exists yet, and the `chats` topic's
   * per-message churn has nothing to say about it. The dialog re-reads it on
   * the `characters`, `projects` and `wardrobe` topics.
   */
  casting: {
    all: ['casting'] as const,
    defaults: (filters: {
      characterIds: string
      userCharacterIds: string
      projectId: string | null
      continuationFromChatId: string | null
      chatType: 'salon' | 'autonomous'
    }) => ['casting', 'defaults', filters] as const,
  },
  /** The Host's Scenario Builder — only its capability probe is cached; runs are streams. */
  scenarioBuilder: {
    all: ['scenario-builder'] as const,
    capabilities: ['scenario-builder', 'capabilities'] as const,
  },
  settings: {
    /** Prefix of every settings read; the `settings` realtime topic refreshes it. */
    all: ['settings'] as const,
    chat: ['settings', 'chat'] as const,
    textReplacements: ['settings', 'text-replacements'] as const,
    generalState: ['settings', 'general-state'] as const,
    taboo: ['settings', 'taboo'] as const,
    dataRetention: ['settings', 'data-retention'] as const,
    characterLog: ['settings', 'character-log'] as const,
    brahmaConsole: ['settings', 'brahma-console'] as const,
    calliope: ['settings', 'calliope'] as const,
    history: ['settings', 'history'] as const,
    characterGeneration: ['settings', 'character-generation'] as const,
    chatParallelCalls: ['settings', 'chat-parallel-calls'] as const,
    webSearch: ['settings', 'web-search'] as const,
  },
  connectionProfiles: {
    all: ['connection-profiles'] as const,
    /** The window in force and its source (`?action=context-window`). Nested under `all`, so a profile write refreshes it. */
    contextWindow: (id: string) => ['connection-profiles', id, 'context-window'] as const,
  },
  embeddingProfiles: {
    all: ['embedding-profiles'] as const,
  },
  imageProfiles: {
    all: ['image-profiles'] as const,
    /** The list ordered for a character / user-character (tag matches first). Nested under `all`, so a profile write refreshes it too. */
    sorted: (characterId?: string, userCharacterId?: string) =>
      ['image-profiles', 'sorted', characterId ?? null, userCharacterId ?? null] as const,
    /** The per-model options schema + LoRA support flag the profile editor renders from. */
    optionsSchema: (provider: string, model: string) =>
      ['image-profiles', 'options-schema', provider, model] as const,
  },
  providers: {
    all: ['providers'] as const,
    /**
     * What one provider server holds in its model cache
     * (`POST /api/v1/models?action=server-state`): a server is its provider,
     * its address and the stored key it is reached with.
     */
    modelServer: (provider: string, baseUrl: string, apiKeyId: string | null) =>
      ['providers', 'model-server', provider, baseUrl, apiKeyId] as const,
  },
  /**
   * A provider's model lists through the provider door (`POST /api/v1/models`,
   * `web/src/app/surfaces/settings-providers/provider-models.ts`): one per
   * capability, provider, stored key, address and source. Never an unsaved key:
   * a list is asked with a stored key or none.
   */
  providerModels: {
    all: ['provider-models'] as const,
    list: (
      capability: string,
      provider: string,
      apiKeyId: string | null,
      baseUrl: string | null,
      source: string,
    ) => ['provider-models', capability, provider, apiKeyId, baseUrl, source] as const,
  },
  projects: {
    all: ['projects'] as const,
    /** Prefix of every `list(...)` key — invalidate after a project write. */
    lists: ['projects', 'list'] as const,
    list: (filters?: Filters) => ['projects', 'list', filters ?? {}] as const,
    detail: (id: string) => ['projects', 'detail', id] as const,
    /** The project's files (`?action=list-files`): its store's files, else legacy rows. */
    files: (projectId: string) => ['projects', projectId, 'files'] as const,
    /** The project's chats, paged (`?action=list-chats`) — an infinite query. */
    chats: (projectId: string) => ['projects', projectId, 'chats'] as const,
    /** The project's linked stores and its own (`/api/v1/projects/{id}/mount-points`). */
    stores: (projectId: string) => ['projects', projectId, 'stores'] as const,
    background: (id: string) => ['projects', id, 'background'] as const,
    state: (id: string) => ['projects', id, 'state'] as const,
  },
  llmLogs: {
    all: ['llm-logs'] as const,
    /** An infinite query: a chat's calls, newest first, a page at a time. */
    byChat: (chatId: string) => ['llm-logs', 'chat', chatId] as const,
    byCharacter: (characterId: string, limit: number) => ['llm-logs', 'character', characterId, limit] as const,
    recent: (limit: number) => ['llm-logs', 'recent', limit] as const,
  },
  system: {
    /**
     * The background-activity snapshot behind the toolbar chips
     * (`GET /api/v1/system/jobs`). Shares the `jobs` realtime topic with
     * `tasksQueue`, which reads the same queue from a different angle.
     */
    jobs: ['system', 'jobs'] as const,
    tasksQueue: ['system', 'tasks-queue'] as const,
    capabilitiesReports: ['system', 'capabilities-reports'] as const,
    autonomousRooms: ['system', 'autonomous-rooms'] as const,
    /** Fan-out status of the conversation-summary regeneration sweep. */
    conversationSummaryRegenerate: ['system', 'conversation-summary-regenerate'] as const,
    dataDir: ['system', 'data-dir'] as const,
    unlock: ['system', 'unlock'] as const,
    /** The startup gate and loading screen's poll (`/api/v1/system/startup-status`). */
    startupStatus: ['system', 'startup-status'] as const,
    /** Which Quilltap this is (`GET /api/v1/system/status`); the Angular shell reads its version. */
    status: ['system', 'status'] as const,
  },
  tools: {
    all: ['tools'] as const,
    /**
     * Prospero's tools as one chat sees them (`?chatId=…&includeSchemas=true`):
     * availability and parameter schemas resolved for that chat. Read by the
     * composer's `/` command menu while it is open.
     */
    byChat: (chatId: string) => ['tools', 'chat', chatId] as const,
    /** The same tools with their availability for one chat, no schemas (`?chatId=…`) — the tool settings dialog. */
    availability: (chatId: string) => ['tools', 'availability', chatId] as const,
    /**
     * The choices Run Tool offers for one tool's parameters, as one character
     * would run it in one chat (`?action=run-tool-choices`). `deps` is the
     * values of the fields some list depends on (the store a file list is for).
     */
    choices: (chatId: string, toolId: string, characterId: string | null, deps: string) =>
      ['tools', 'choices', chatId, toolId, characterId, deps] as const,
  },
  customTools: {
    all: ['custom-tools'] as const,
    /**
     * Pascal's roster for one chat, merged across every character participant's
     * perspective. Resolved fresh server-side on every request — a `.tool.json`
     * edit must show up on the next popup open — so callers should not hold this
     * cached across an open.
     */
    byChat: (chatId: string) => ['custom-tools', chatId] as const,
    /**
     * The runs held for the operator in one chat (operator intervention).
     * Refreshed by the `customToolInterventions` realtime topic.
     */
    interventions: (chatId: string) => ['custom-tools', chatId, 'interventions'] as const,
    /**
     * Pascal's Workbench: every definition in every store, no
     * per-invoker shadowing. Fresh per request, same doctrine as `byChat`.
     */
    library: () => ['custom-tools', 'library'] as const,
    /**
     * Run presets for one tool as one character sees them —
     * `Tools/{toolName}.{preset}.settings.json` across the character → group →
     * project → General walk, listed by the run dialog. Invalidated after a
     * save; refetched per dialog open, same doctrine as `byChat` (the files
     * live in stores the user edits).
     */
    presets: (chatId: string, asCharacterId: string | null, toolName: string) =>
      ['custom-tools', chatId, 'presets', asCharacterId ?? '', toolName] as const,
    /** The Workbench save-target list, grouped by attachment. */
    destinations: () => ['custom-tools', 'destinations'] as const,
    /**
     * One `.tool.json` as the Workbench editor opened it (content + mtime);
     * `'new'` stands in for an unsaved draft so the key shape stays uniform.
     */
    file: (source: { mountPointId: string; path: string } | null) =>
      source
        ? (['custom-tools', 'file', source.mountPointId, source.path] as const)
        : (['custom-tools', 'file', 'new'] as const),
  },
  /**
   * Tool loops with no stream of their own, as the log shows them
   * (`GET /api/v1/system/agent-runs?scope=…`). Refreshed by the `agentRuns`
   * realtime topic, scoped the same way.
   */
  agentRuns: {
    all: ['agent-runs'] as const,
    /** The runs under way in one scope: a chat id, or the Workbench. */
    scope: (scope: string) => ['agent-runs', scope] as const,
  },
  /**
   * The Commonplace Book's settings-tab reads (`/api/v1/memories?action=…`):
   * fan-out job status, the config documents the cards edit, and the
   * maintenance ledger.
   */
  memories: {
    all: ['memories'] as const,
    regenerateStatus: ['memories', 'regenerate-status'] as const,
    backfillProgress: ['memories', 'backfill-progress'] as const,
    recallConfig: ['memories', 'recall-config'] as const,
    consolidationConfig: ['memories', 'consolidation-config'] as const,
    extractionModeConfig: ['memories', 'extraction-mode-config'] as const,
    maintenanceConfig: ['memories', 'maintenance-config'] as const,
    extractionLimitsConfig: ['memories', 'extraction-limits-config'] as const,
    /** The maintenance ledger (parent memory); the `memories` topic refreshes it after a run. */
    maintenanceStatus: ['memories', 'maintenance-status'] as const,
    characterMemoryCounts: ['memories', 'character-memory-counts'] as const,
    /** Prefix of every `list(...)` key — invalidate after a memory write. */
    lists: ['memories', 'list'] as const,
    /**
     * One page of one character's memories (`GET /api/v1/memories?…`). The
     * search term, sort, filters and page are all in the key, so a slow
     * response for an older search term can never land over a newer one.
     */
    list: (filters: Filters) => ['memories', 'list', filters ?? {}] as const,
    /** The per-chat row count the Salon sidebar renders beside its delete control. */
    chatCount: (chatId: string) => ['memories', 'chat-count', chatId] as const,
  },
  userProfile: {
    detail: ['user', 'profile'] as const,
  },
  roleplayTemplates: {
    all: ['roleplay-templates'] as const,
  },
  /** System-prompt templates (`/api/v1/prompt-templates`): built-ins and the user's own. */
  promptTemplates: {
    all: ['prompt-templates'] as const,
    list: () => ['prompt-templates', 'list'] as const,
  },
  images: {
    all: ['images'] as const,
    list: (filters?: Filters) => ['images', 'list', filters ?? {}] as const,
  },
  apiKeys: {
    all: ['api-keys'] as const,
  },
  themes: {
    all: ['themes'] as const,
    registrySources: ['themes', 'registry-sources'] as const,
    registry: ['themes', 'registry'] as const,
    /** One theme's compiled CSS, choices, icons and images (`/api/v1/themes/[id]?action=tokens`). */
    tokens: (themeId: string) => ['themes', 'tokens', themeId] as const,
  },
  /** Theme drafts (`Themes/<id>/` in Quilltap General), the Calliope editor's work. */
  themeDrafts: {
    all: ['theme-drafts'] as const,
    list: ['theme-drafts', 'list'] as const,
    detail: (id: string) => ['theme-drafts', 'detail', id] as const,
  },
  mountPoints: {
    all: ['mount-points'] as const,
    /** Prefix of every `list(...)` key — a store's counts appear in the list. */
    lists: ['mount-points', 'list'] as const,
    list: (filters?: Filters) => ['mount-points', 'list', filters ?? {}] as const,
    /** Prefix of every read about one store — the `mountPoints` topic's scoped refetch. */
    store: (id: string) => ['mount-points', 'store', id] as const,
    /** One store's record (`GET /api/v1/mount-points/[id]`, with capabilities). */
    detail: (id: string) => ['mount-points', 'store', id, 'detail'] as const,
    /** One store's browser listing (`GET …/[id]/files`: files and folders). */
    files: (id: string) => ['mount-points', 'store', id, 'files'] as const,
    /** The files that cut-off saves left in one store's folder (`GET …/[id]?action=leftovers`). */
    leftovers: (id: string) => ['mount-points', 'store', id, 'leftovers'] as const,
    /** Where one file appears (`GET …/[id]/files/<path>?action=links`). */
    links: (id: string, path: string) => ['mount-points', 'store', id, 'links', path] as const,
    /** One file's text, for a viewer (`GET …/[id]/files/<path>`). */
    content: (id: string, path: string) => ['mount-points', 'store', id, 'content', path] as const,
    /** One `.docx` rendered for viewing (`GET …/[id]/files/<path>?action=render-html`). */
    rendered: (id: string, path: string) => ['mount-points', 'store', id, 'rendered', path] as const,
    /** Files loose in the files directory, in no store (`GET …?action=stray-files`). */
    strayFiles: () => ['mount-points', 'stray-files'] as const,
    /**
     * Documents matching a typed fragment, by file name and path (`GET
     * …?action=search-files`) — the composer's `#` menu. The term is the third
     * element; the menu reads it back to tell a list for the same query from a
     * stale one.
     */
    fileSearch: (term: string, limit: number) => ['mount-points', 'file-search', term, limit] as const,
  },
  tags: {
    all: ['tags'] as const,
    list: (filters?: Filters) => ['tags', 'list', filters ?? {}] as const,
    /** One entity's tags (`<entity route>?action=get-tags`), keyed by that route. */
    ofEntity: (entityPath: string) => ['tags', 'entity', entityPath] as const,
  },
  plugins: {
    all: ['plugins'] as const,
    /** Every loaded plugin with the registry's stats (`GET /api/v1/plugins`). */
    list: () => ['plugins', 'list'] as const,
    /** Newer versions on npm (`?action=check-upgrades`). */
    upgrades: () => ['plugins', 'upgrades'] as const,
    config: (pluginName: string) => ['plugins', pluginName, 'config'] as const,
  },
  photos: {
    all: ['photos'] as const,
    list: (filters?: Filters) => ['photos', 'list', filters ?? {}] as const,
    /** The albums the `/photos` selector offers. */
    albums: () => ['photos', 'albums'] as const,
    /** The stores an item's picture may be saved to, keyed by the item's `save-targets` URL. */
    saveTargets: (url: string) => ['photos', 'save-targets', url] as const,
  },
  /** The chat-less document surface (`/api/v1/documents`), as the document picker reads it. */
  documents: {
    all: ['documents'] as const,
    accessibleStores: () => ['documents', 'accessible-stores'] as const,
    recentDocuments: () => ['documents', 'recent-documents'] as const,
    /**
     * The source of a diagram file a Markdown image links to
     * (`?action=read-diagram-source`, #768). A relative link (#769) is keyed
     * by the document it is resolved against as well.
     */
    diagramSource: (
      href: string,
      document?: { scope: string; mountPoint?: string | null; filePath: string } | null,
    ) =>
      document
        ? (['documents', 'diagram-source', href, document.scope, document.mountPoint ?? null, document.filePath] as const)
        : (['documents', 'diagram-source', href] as const),
  },
  files: {
    all: ['files'] as const,
    list: (filters?: Filters) => ['files', 'list', filters ?? {}] as const,
    folders: (projectId?: string) => ['files', 'folders', projectId ?? null] as const,
    content: (url: string) => ['files', 'content', url] as const,
  },
  wardrobe: {
    /**
     * Every wardrobe read held in the query cache. Invalidate after an equip
     * commits — a put-on gesture moves the wear ledger's tallies.
     */
    all: ['wardrobe'] as const,
    /** Prefix of every `list(...)` key — invalidate after an item mutation. */
    lists: ['wardrobe', 'list'] as const,
    /**
     * One wardrobe container's own collection read, by
     * `encodeWardrobeContainer` (`scope:id`). `includeArchived` is part of
     * the key — the two are different server responses.
     */
    list: (containerKey: string, filters: { includeArchived: boolean }) =>
      ['wardrobe', 'list', containerKey, filters] as const,
    /**
     * A character's merged wardrobe (`?shared=true`), the pool the server
     * builds: own > group > project > General. Under `lists`, so an item
     * mutation's prefix invalidation and the `wardrobe` realtime topic
     * refresh it with every other list.
     */
    pool: (
      characterId: string,
      filters: { projectId: string | null; chatId: string | null; includeArchived: boolean },
    ) => ['wardrobe', 'list', 'pool', characterId, filters] as const,
    /**
     * Prefix of every `folders(...)` key — invalidate after any item write
     * (an item's folder may be new) and after every folder mutation.
     */
    folderLists: ['wardrobe', 'folders'] as const,
    /** One wardrobe container's folder tree (`?action=folders`), by `encodeWardrobeContainer`. */
    folders: (tierKey: string) => ['wardrobe', 'folders', tierKey] as const,
    /**
     * One wardrobe container's own `Wardrobe/instructions.md`
     * (`?action=instructions`), by `encodeWardrobeContainer`. Deliberately NOT
     * under the `wardrobe.all` prefix: the text sits in an open editor, and an
     * item-list invalidation must not re-read it under the author's hands.
     */
    instructions: (containerKey: string) => ['wardrobe-instructions', containerKey] as const,
    /** The vision profiles Import from image may read a photograph with (GET analyze-image). */
    visionProfiles: ['wardrobe', 'vision-profiles'] as const,
    /** The usual model and the web's reach for Import from instructions (GET design-defaults). */
    designDefaults: ['wardrobe', 'design-defaults'] as const,
    /**
     * What every character in one chat is wearing (`?action=outfit`). Under
     * `wardrobe` so `wardrobe.all` invalidation after an equip refreshes it.
     */
    outfit: (chatId: string) => ['wardrobe', 'outfit', chatId] as const,
    /**
     * Each character's equipped outfit in one chat with item titles resolved
     * (`?action=outfit-summary`) — what Merge In offers as "same as last conversation".
     */
    outfitSummary: (chatId: string) => ['wardrobe', 'outfit-summary', chatId] as const,
    /** Prefix of every history read for a chat — the `chats` realtime topic refetches it. */
    histories: (chatId: string) => ['wardrobe', 'history', chatId] as const,
    /** One character's outfit timeline in a chat (`?action=wardrobe-history`). */
    history: (chatId: string, characterId: string) => ['wardrobe', 'history', chatId, characterId] as const,
    /**
     * One item's wear-ledger breakdown (`?action=wear-history`). Keyed by item
     * id first (the ledger's own key, so `wearHistory(id)` prefix-invalidates
     * every route it was read through), then the item route it was read from.
     */
    wearHistory: (itemId: string, itemUrl?: string) =>
      itemUrl === undefined
        ? (['wardrobe', 'wear-history', itemId] as const)
        : (['wardrobe', 'wear-history', itemId, itemUrl] as const),
    /**
     * One item's picture history (`/api/v1/wardrobe/[itemId]/images`). Keyed
     * by item id first so `images(id)` prefix-invalidates every container the
     * history was read through.
     */
    images: (itemId: string, containerKey?: string) =>
      containerKey === undefined
        ? (['wardrobe', 'images', itemId] as const)
        : (['wardrobe', 'images', itemId, containerKey] as const),
  },
  /**
   * The Inventory (Pascal the Croupier): objects in four tiers, and what each
   * character carries per chat. `tierKey` is `encodeWardrobeContainer`'s
   * `scope:id` (plus `|shared` for a character's whole reachable pool).
   */
  inventory: {
    all: ['inventory'] as const,
    /** Prefix of every `list(...)` key — invalidate after any object write. */
    lists: ['inventory', 'list'] as const,
    list: (tierKey: string, filters: { includeArchived: boolean; projectId?: string | null }) =>
      ['inventory', 'list', tierKey, filters] as const,
    /** Prefix of every `folders(...)` key — invalidate after folder or object writes. */
    folderLists: ['inventory', 'folders'] as const,
    folders: (tierKey: string) => ['inventory', 'folders', tierKey] as const,
    /** Prefix of every `archetypes(...)` key. */
    archetypeLists: ['inventory', 'archetypes'] as const,
    /** The archetypes a tier can reach, for the instantiate picker. */
    archetypes: (tierKey: string, projectId?: string | null) => ['inventory', 'archetypes', tierKey, projectId ?? null] as const,
    /** One object's pictures. */
    images: (itemId: string) => ['inventory', 'images', itemId] as const,
    /** Prefix of every `equipped(...)` key. */
    equippedLists: ['inventory', 'equipped'] as const,
    /** What every cast member carries in one chat (`?action=inventory`). The `chats` topic refetches it. */
    equipped: (chatId: string) => ['inventory', 'equipped', chatId] as const,
  },
  /**
   * The Atlas: named things in four tiers. `tierKey` is
   * `encodeWardrobeContainer`'s `scope:id`.
   */
  atlas: {
    all: ['atlas'] as const,
    /** Prefix of every `list(...)` key. */
    lists: ['atlas', 'list'] as const,
    list: (tierKey: string, filters: { includeArchived: boolean }) => ['atlas', 'list', tierKey, filters] as const,
    /** Prefix of every `folders(...)` key. */
    folderLists: ['atlas', 'folders'] as const,
    folders: (tierKey: string) => ['atlas', 'folders', tierKey] as const,
    /** Prefix of every `overlaps(...)` key. */
    overlapLists: ['atlas', 'overlaps'] as const,
    /** Terms a tier's entries share with other reachable entries or with characters. */
    overlaps: (tierKey: string) => ['atlas', 'overlaps', tierKey] as const,
    /** One entry's pictures. */
    images: (entryId: string) => ['atlas', 'images', entryId] as const,
    /** The connection profile Brahma would draft from the lore with, for a tier. */
    loreDefaults: (tierKey: string) => ['atlas', 'lore-defaults', tierKey] as const,
    /** Prefix of every `cardLorebook(...)` key. */
    cardLorebookLists: ['atlas', 'card-lorebook'] as const,
    /** Whether a character's imported card carried a lorebook, and how much of it is not yet filed. */
    cardLorebook: (characterId: string) => ['atlas', 'card-lorebook', characterId] as const,
  },
  /**
   * Disguises: false faces kept on four tiers of shelf. `tierKey` is
   * `encodeWardrobeContainer`'s `scope:id`.
   */
  disguises: {
    all: ['disguises'] as const,
    /** Prefix of every `list(...)` key. */
    lists: ['disguises', 'list'] as const,
    list: (tierKey: string, filters: { includeArchived: boolean }) => ['disguises', 'list', tierKey, filters] as const,
    /** Prefix of every `folders(...)` key. */
    folderLists: ['disguises', 'folders'] as const,
    folders: (tierKey: string) => ['disguises', 'folders', tierKey] as const,
    /** Prefix of every `reach(...)` key. */
    reachLists: ['disguises', 'reach'] as const,
    /** The disguises one character can be given (`GET …/characters/[id]/disguises?action=reach`). */
    reach: (characterId: string, projectId?: string | null) => ['disguises', 'reach', characterId, projectId ?? null] as const,
    /** One disguise's portraits. */
    images: (disguiseId: string) => ['disguises', 'images', disguiseId] as const,
    /** The letters waiting for one disguise (`GET …/disguises/[disguiseId]?action=held-mail`). */
    heldMail: (disguiseId: string) => ['disguises', 'held-mail', disguiseId] as const,
  },
  mailbox: {
    all: ['mailbox'] as const,
    /** Letters in a chat-participant character's Mail/ folder (Compose Mail dialog). */
    byCharacter: (chatId: string, characterId: string) =>
      ['mailbox', chatId, characterId] as const,
  },
  /** The help library (`/api/v1/help-docs`): the index, one document, a text search. */
  helpDocs: {
    all: ['help-docs'] as const,
    index: ['help-docs', 'index'] as const,
    /** The help-chat count the Guide tab shows (`?action=chat-count`). */
    chatCount: ['help-docs', 'chat-count'] as const,
    doc: (slug: string) => ['help-docs', 'doc', slug] as const,
    search: (query: string) => ['help-docs', 'search', query] as const,
  },
  helpChat: {
    all: ['help-chat'] as const,
    entity: (apiUrl: string) => ['help-chat', 'entity', apiUrl] as const,
    eligibility: ['help-chat', 'eligibility'] as const,
    pastChats: ['help-chat', 'past-chats'] as const,
  },
  brahmaConsole: {
    all: ['brahma-console'] as const,
    pastChats: ['brahma-console', 'past-chats'] as const,
    /** One conversation's engine, mode and sources. */
    chat: (chatId: string) => ['brahma-console', 'chat', chatId] as const,
    messages: (chatId: string) => ['brahma-console', 'messages', chatId] as const,
  },
  /** Calliope's conversations about a theme draft (`/api/v1/calliope`). */
  calliope: {
    all: ['calliope'] as const,
    byDraft: (draftId: string) => ['calliope', 'draft', draftId] as const,
    messages: (chatId: string) => ['calliope', 'messages', chatId] as const,
    /** Every picture route (refetched when her model changes). */
    pictureRoutes: ['calliope', 'picture-route'] as const,
    /** What a Send would do with an attached picture, for a conversation (or none yet) and the describers tried. */
    pictureRoute: (chatId: string, tried: readonly string[]) =>
      ['calliope', 'picture-route', chatId, tried.join(',')] as const,
  },
  /**
   * The global search dialog (`GET /api/v1/ui/search`), an infinite query:
   * one page of groups for several types, or one type paged. The term and the
   * type filter are the key, so a slow answer for an earlier term or filter is
   * never the one on screen.
   */
  uiSearch: {
    all: ['ui-search'] as const,
    results: (query: string, types: readonly string[]) => ['ui-search', query, [...types].sort()] as const,
    /** The toolbar's inline dropdown: every type's best few (`perType=5`). */
    inline: (query: string) => ['ui-search', 'inline', query] as const,
  },
  home: {
    /** Home dashboard payload for the workspace home tab. */
    all: ['home'] as const,
  },
  dynamicBackgrounds: {
    all: ['dynamic-backgrounds'] as const,
    /**
     * A page's collage status. The settings that change what is drawn
     * (uncensored allowance, interval) are part of the key, so a change draws
     * the next collage under the new rule at once.
     */
    status: (
      scope: 'home' | 'project' | 'character',
      id: string | null,
      orientation: 'landscape' | 'portrait',
      rule: { allowUncensored: boolean; refreshMinutes: number },
    ) => ['dynamic-backgrounds', scope, id ?? '', orientation, rule.allowUncensored, rule.refreshMinutes] as const,
  },
} as const
