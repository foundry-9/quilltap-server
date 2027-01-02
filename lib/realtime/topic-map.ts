/**
 * Realtime topic → query-key mapping
 *
 * The one table translating a server topic into the TanStack Query keys it
 * makes stale. Keeping it boring is the whole point of naming topics after
 * `lib/query/keys.ts` namespaces (see the realtime feature doc, decision 8):
 * adding an entity is one row here and one row in `REALTIME_TOPICS`.
 *
 * An unrecognised topic is ignored, deliberately. A tab left open across a
 * server upgrade will be handed topics its build has never heard of, and the
 * correct response is to shrug — never to throw inside a socket message
 * handler.
 *
 * @module lib/realtime/topic-map
 */

import { queryKeys } from '@/lib/query/keys'

/** A query key prefix to invalidate. */
export type QueryKeyPrefix = readonly unknown[]

/**
 * What else goes stale when a store is made, renamed, frozen or unfrozen: every list
 * that offers stores to open or to save into, and what a search answers with. What is
 * *in* a store is the same on either side of the switch.
 */
const STORE_CHOICES: readonly QueryKeyPrefix[] = [
  queryKeys.photos.all,
  queryKeys.customTools.all,
  queryKeys.documents.accessibleStores(),
  queryKeys.chats.storeChoices,
  queryKeys.groups.storeLists,
  queryKeys.uiSearch.all,
]

/**
 * Every prefix that holds something of the instance: what a reconnect reads
 * again, because a client that was offline has no idea what it missed, and what
 * the topic `all` reads again, because a restore, an import or a wipe may have
 * changed any of it. A query key outside it goes stale in the other windows, so
 * `topic-map.test.ts` fails on a new namespace that is not here. Left out on
 * purpose:
 *
 * - `providerModels`: each read asks a provider for its model list, which is
 *   the provider's to change and no row of ours. Two reads that are here go out as well,
 *   `plugins.upgrades` (npm) and `providers.modelServer` (a model server): their
 *   namespaces hold what an instance does change, and each is read again only
 *   while its card or window is open.
 * - `helpDocs`: changes only with an upgrade.
 * - the rest of `system`: start-up, the lock, the data folder, saved reports.
 * - `wardrobe.instructions`: the text sits in an open editor, which takes what
 *   is read over what is being typed.
 */
export const ALL_REALTIME_PREFIXES: readonly QueryKeyPrefix[] = [
  queryKeys.system.jobs,
  queryKeys.system.tasksQueue,
  queryKeys.system.autonomousRooms,
  queryKeys.home.all,
  queryKeys.dynamicBackgrounds.all,
  queryKeys.chats.all,
  // The chips' own prefix, outside `chats.all`.
  queryKeys.chats.atlasMentionLists,
  queryKeys.scenarios.all,
  queryKeys.scenarioBuilder.all,
  queryKeys.casting.all,
  queryKeys.histories.all,
  queryKeys.projects.all,
  queryKeys.groups.all,
  queryKeys.characters.all,
  queryKeys.tags.all,
  queryKeys.userProfile.detail,
  queryKeys.mountPoints.all,
  queryKeys.documents.all,
  queryKeys.files.all,
  queryKeys.photos.all,
  queryKeys.images.all,
  queryKeys.mailbox.all,
  queryKeys.memories.all,
  queryKeys.inventory.all,
  queryKeys.wardrobe.all,
  queryKeys.atlas.all,
  queryKeys.disguises.all,
  // Held custom-tool runs (operator intervention) are under the custom-tools
  // namespace too.
  queryKeys.customTools.all,
  queryKeys.tools.all,
  queryKeys.agentRuns.all,
  queryKeys.llmLogs.all,
  queryKeys.themes.all,
  queryKeys.themeDrafts.all,
  queryKeys.brahmaConsole.all,
  queryKeys.calliope.all,
  queryKeys.helpChat.all,
  // The settings kept under other namespaces (the memory documents, the job
  // cap) are reached by `memories.all` and `system.tasksQueue` above.
  queryKeys.settings.all,
  queryKeys.promptTemplates.all,
  queryKeys.roleplayTemplates.all,
  queryKeys.plugins.all,
  queryKeys.providers.all,
  queryKeys.connectionProfiles.all,
  queryKeys.imageProfiles.all,
  queryKeys.embeddingProfiles.all,
  queryKeys.apiKeys.all,
  queryKeys.uiSearch.all,
]

/**
 * Resolve the query-key prefixes a topic invalidates.
 *
 * When `id` is present the change is row-scoped, and we narrow to that row's
 * keys rather than sweeping the whole namespace — an avatar landing in one
 * chat should not refetch every other open Salon tab.
 *
 * @returns The prefixes to invalidate; empty for an unknown topic.
 */
export function queryKeysForTopic(topic: string, id?: string): readonly QueryKeyPrefix[] {
  switch (topic) {
    case 'all':
      // A restore, an import or a wipe has ended: no narrower topic says enough.
      return ALL_REALTIME_PREFIXES

    case 'jobs':
      // The chips and the tasks queue read the same queue through different
      // endpoints, so one topic drives both.
      return [queryKeys.system.jobs, queryKeys.system.tasksQueue]

    case 'autonomousRooms':
      // The chat lists that include rooms carry each room's `runState` (Merge In
      // goes by it, #1234), so a Pause, a Stop or a start has to reach them too.
      // The key matches every such list, a searched one included.
      return [queryKeys.system.autonomousRooms, queryKeys.chats.list({ includeAutonomous: true })]

    case 'chats':
      return id
        ? [
            queryKeys.chats.detail(id),
            queryKeys.chats.state(id),
            queryKeys.chats.background(id),
            // The story-background and avatar jobs already publish
            // `{topic:'chats', id: chatId}` on completion, so a Lantern
            // backdrop or an Aurora repaint refreshes the gallery for free.
            queryKeys.chats.gallery(id),
            // Pending Informs. A post inserts the Host record (which publishes
            // `chats`), a consumed row rides the assistant-message insert, and
            // a cancel publishes the topic explicitly — so the composer chips
            // stay honest without a poll.
            queryKeys.chats.informs(id),
            // The Salon avatar timeline. A bound avatar (the avatar job, or
            // a hand-set one) is recorded by the timeline's writer, which
            // publishes `chats`.
            queryKeys.chats.avatarTimeline(id),
            // The disguise ledger: who wears what face, and since when.
            // Its writer (`disguiseTimeline.record`) publishes `chats`.
            queryKeys.chats.disguiseLedger(id),
            // Name chips for absent characters. A new message — the only
            // thing that can name someone — publishes `chats`.
            queryKeys.chats.absentMentions(id),
            // Token and cost totals. A new message publishes `chats`.
            queryKeys.chats.cost(id),
            // Atlas chips. A new message (or a scenario row) is what can name
            // a thing, and it publishes `chats`.
            queryKeys.chats.atlasMentions(id),
            // What everyone in the chat is wearing. An LLM's wardrobe_* call
            // or an Aurora announcement lands as a message, which publishes
            // `chats` — without this a tool-driven outfit change left the
            // wardrobe dialog's cached snapshot stale (bug 198).
            queryKeys.wardrobe.outfit(id),
            // The same chat's worn outfit as the Merge dialog reads it
            // ("same as last conversation"), stale for the same reason.
            queryKeys.wardrobe.outfitSummary(id),
            // Every character's outfit timeline in the chat. A tool call or a
            // parent-side replay of the turn's history settle publishes
            // `chats`, so the History tab stays honest under an open dialog.
            queryKeys.wardrobe.histories(id),
            // What everyone in the chat carries (the Inventory). An equip
            // posts Pascal's line, which publishes `chats`; a write from the
            // equip chokepoint publishes it too.
            queryKeys.inventory.equipped(id),
            // Which custom tools the chat may run. Availability gates read
            // what the invoker carries, their fact sheet and progressions —
            // an equip, a Pascal effect or a tool call all publish `chats` —
            // so the composer's wand, the `/` commands and the run dialog
            // must re-resolve the roster rather than keep the one they
            // opened with. The prefix also reaches the chat's held runs and
            // tool presets, which are cheap to re-read.
            queryKeys.customTools.byChat(id),
            // Where the scene came from. A scenario change posts the Host's
            // revision announcement, which publishes `chats`.
            queryKeys.chats.scenarioSource(id),
          ]
        : [queryKeys.chats.all]

    case 'chatRuns':
      // The consoles' conversations. The Salon and Help hold theirs outside the
      // cache, and listen for the topic themselves.
      return id
        ? [queryKeys.brahmaConsole.chat(id), queryKeys.brahmaConsole.messages(id), queryKeys.calliope.messages(id)]
        : [queryKeys.brahmaConsole.all, queryKeys.calliope.all]

    case 'chatDocuments':
      // The lists of documents lately open, which the picker reads. The panes
      // of an open Salon are held outside the cache, and it listens for the
      // topic itself (`SalonDocuments`).
      return id
        ? [queryKeys.chats.recentDocuments(id), queryKeys.documents.recentDocuments()]
        : [queryKeys.documents.recentDocuments()]

    case 'chatLists':
      // The set of chats changed, or a chat's title or project did (#866).
      // Only the collection reads: a row hint on `chats` is published on
      // every message, and `chats.all` would refetch every open Salon tab.
      return [queryKeys.chats.lists]

    case 'storytellerRounds':
      // Scoped by chat id: the board for that chat re-reads its round.
      return id ? [queryKeys.chats.storytellerRound(id)] : [queryKeys.chats.all]

    case 'customToolInterventions':
      // Scoped by chat id: the hold dialog for that chat re-reads its queue.
      return id ? [queryKeys.customTools.interventions(id)] : [queryKeys.customTools.all]

    case 'agentRuns':
      // Scoped by the run's scope (a chat id, or the Workbench): that log re-reads.
      return id ? [queryKeys.agentRuns.scope(id)] : [queryKeys.agentRuns.all]

    case 'histories':
      // History cards, and the Salon's close dividers (a close publishes this).
      return [queryKeys.histories.all, queryKeys.chats.sceneClosesAll]

    case 'settings':
      // An instance-wide setting or a text-replacement rule was written. The
      // Commonplace Book's settings documents sit under `memories`, and the
      // job cap is read with the tasks queue; the memories themselves are left
      // alone.
      return [
        queryKeys.settings.all,
        queryKeys.memories.recallConfig,
        queryKeys.memories.consolidationConfig,
        queryKeys.memories.extractionModeConfig,
        queryKeys.memories.maintenanceConfig,
        queryKeys.memories.extractionLimitsConfig,
        queryKeys.system.tasksQueue,
      ]

    case 'profiles':
    case 'apiKeys':
      // A connection, image or embedding profile was written, or another made
      // the default. Each prefix also reaches what hangs under its list. The API
      // keys re-read too: a new profile may use a key this window has not seen,
      // which `findTroubledProfiles` would report as missing.
      //
      // An API key added, changed or deleted (#1098) reaches the same lists: a
      // profile's row carries its key's label and whether it has one at all
      // (`ProfileRow.apiKey`), and a key write does not write the profile.
      return [
        queryKeys.connectionProfiles.all,
        queryKeys.imageProfiles.all,
        queryKeys.embeddingProfiles.all,
        queryKeys.apiKeys.all,
      ]

    case 'themes':
      // Installed themes and the drafts (an install bumps a draft's version).
      return [queryKeys.themes.all, queryKeys.themeDrafts.all]

    case 'projects':
      return id
        ? [
            queryKeys.projects.detail(id),
            queryKeys.projects.state(id),
            queryKeys.projects.background(id),
            // The lists show a project's name, glyph and counts, and the
            // project's own chat list changes when a chat joins, leaves or is
            // renamed (#866). Other projects' own queries are left alone.
            queryKeys.projects.chats(id),
            queryKeys.projects.lists,
          ]
        : [queryKeys.projects.all]

    case 'characters':
      return id
        ? [
            queryKeys.characters.detail(id),
            queryKeys.characters.prompts(id),
            queryKeys.characters.subprompts(id),
            queryKeys.characters.photos(id),
            queryKeys.characters.stats(id),
            // The lists show a row's name, title, picture, tags and favourite
            // mark, so a change to one character is a change to every list
            // that holds it (#786). The other characters' own queries are left
            // alone.
            queryKeys.characters.lists,
          ]
        : [queryKeys.characters.all]

    case 'memories':
      // Scoped by chat id, not by memory id — see REALTIME_TOPICS. The bare
      // topic sweeps the namespace, which is what a batch delete spanning
      // several chats has to fall back to.
      return id ? [queryKeys.memories.chatCount(id)] : [queryKeys.memories.all]

    case 'inventory':
      // An object file was written — through any Inventory location (the
      // operator's dialog, a character's inventory_* tool, a Pascal effect), or
      // by a job child's buffered write; an open dialog's lists, folders and
      // archetype pickers re-read, and so does every Carrying-now pane, which
      // shows the objects resolved. The dialog leaves its own writes' refresh
      // to this.
      return [
        queryKeys.inventory.lists,
        queryKeys.inventory.folderLists,
        queryKeys.inventory.archetypeLists,
        queryKeys.inventory.equippedLists,
      ]

    case 'atlas':
      // An Atlas entry or folder was written — through any Atlas location, or
      // by a job child's document write under `Atlas/`. The browser's lists,
      // folders and overlap notices re-read, and so does every chat's chips,
      // whose popups show the entries' text. A card lorebook's offer counts
      // what is not yet filed, so it re-reads too.
      return [
        queryKeys.atlas.lists,
        queryKeys.atlas.folderLists,
        queryKeys.atlas.overlapLists,
        queryKeys.atlas.cardLorebookLists,
        queryKeys.chats.atlasMentionLists,
      ]

    case 'disguises':
      // A disguise file or folder was written — through any disguise location,
      // or by a job child's document write under `Disguises/`. The library's
      // lists and folders re-read, and so does every wearer's picker.
      return [queryKeys.disguises.lists, queryKeys.disguises.folderLists, queryKeys.disguises.reachLists]

    case 'wardrobe':
      // A wardrobe file or folder was written — through any wardrobe location
      // (the operator's dialog, a character's wardrobe_* tool, a Pascal
      // effect), or by a job child's buffered write; an open browser's lists
      // and folder trees re-read. The browser leaves its own folder writes'
      // refresh to this.
      return [queryKeys.wardrobe.lists, queryKeys.wardrobe.folderLists]

    case 'mountPoints':
      // Scoped by store id: that store's detail, listing and link lookups,
      // plus the store lists (their counts move). Bare, the set of stores
      // changed, or what one is called or allows: the namespace, and every list
      // that offers stores.
      return id ? [queryKeys.mountPoints.store(id), queryKeys.mountPoints.lists] : [queryKeys.mountPoints.all, ...STORE_CHOICES]

    default:
      return []
  }
}
