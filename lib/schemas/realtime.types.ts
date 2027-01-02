/**
 * Realtime Event Type Definitions
 *
 * The wire format for the realtime invalidation socket
 * (`/api/v1/system/realtime/stream`). Deliberately tiny: an event says *which
 * slice of server state changed*, never *what it changed to*. The HTTP API
 * stays the single source of truth for the data itself; the socket only says
 * when to look again.
 *
 * Client-safe — types and Zod only, no server imports.
 *
 * @module schemas/realtime.types
 */

import { z } from 'zod';

/**
 * Canonical topic names.
 *
 * Each one but `all` is (or maps 1:1 onto) a namespace in `lib/query/keys.ts`, which is
 * what keeps the client's `topic-map` boring: adding an entity is one row in
 * each of the two files. The wire schema still accepts *any* string, so a
 * server that learns a new topic can't break an older tab — see
 * `lib/realtime/topic-map.ts`, which ignores what it doesn't recognise.
 */
export const REALTIME_TOPICS = [
  /**
   * Everything may have changed: a restore, an import, Delete All Data or a
   * relink from a backup has ended, whole or halfway. Its publishers send it as
   * the last thing they do, because a row's own hint, sent while rows are still
   * being written, has a window read a state that is half made. Never with an id.
   * A window does what it does when its socket comes back: it reads every prefix
   * again and runs the listeners of every topic.
   */
  'all',
  /** Background-job lifecycle and inline activity spans — the toolbar chips. */
  'jobs',
  /** Autonomous-room run state and budgets. */
  'autonomousRooms',
  /** Chats: list membership, detail, per-chat background/state. */
  'chats',
  /**
   * A run (a reply being written) has ended in a conversation, whichever kind:
   * a Salon chat, a Console or Calliope conversation, a help chat. Scoped by
   * chat id. A page that shows a run it does not hold the stream of reads the
   * conversation again (`lib/chat/turn-control.ts`).
   */
  'chatRuns',
  /**
   * A chat's open documents: one opened, closed, or given another path or
   * store, by anyone (`ChatDocumentsRepository`). Scoped by chat id; the
   * chat-less document page's rows carry its sentinel id. An open Salon reads
   * its documents again, so a file deleted or moved elsewhere without a
   * Librarian note leaves no pane behind (#1153).
   */
  'chatDocuments',
  /**
   * The chat lists only: a chat created, deleted, renamed or moved between
   * projects (`ChatsRepository`). Collection-wide. Kept apart from `chats`,
   * whose bare form sweeps every open Salon tab and whose row form is
   * published on every message.
   */
  'chatLists',
  /** Projects, including their story backgrounds. */
  'projects',
  /** Characters and their prompts/photos. */
  'characters',
  /**
   * Document stores, their indexing/embedding status, and their files and
   * folders. Scoped by store id (`publishMountChange`): that store's browser
   * re-reads.
   */
  'mountPoints',
  /**
   * The Commonplace Book's rows. Scoped by *chat* id rather than by memory id
   * — the count beside a Salon's Delete Memories button is what watches this,
   * and a memory's own id would mean nothing to it.
   */
  'memories',
  /**
   * Inventory objects: a file created, instantiated, edited, archived or
   * moved — published by every write through an Inventory location.
   * Collection-wide: lists, folders, archetype pickers, and every chat's
   * carried view (which shows the objects resolved). A change to *which*
   * objects a chat carries is the `chats` topic's.
   */
  'inventory',
  /**
   * Atlas entries: a file created, edited, archived, moved or deleted, or a
   * folder made, renamed or removed — published by every write through an
   * Atlas location (`lib/atlas/location.ts`). Collection-wide: the browser's
   * lists, folders and overlap notices, and every chat's Atlas chips (an
   * edited entry changes what a chip's popup says).
   */
  'atlas',
  /**
   * Disguises: a file created, edited, archived, moved or deleted, or a folder
   * made, renamed or removed — published by every write through a disguise
   * location (`lib/disguises/location.ts`). Collection-wide: the library's
   * lists, folders and the wearers' pickers. What a chat's seats are
   * *wearing* is the `chats` topic's.
   */
  'disguises',
  /**
   * Wardrobe items and folders: a file created, edited, archived, deleted or
   * filed, or a folder made, renamed or removed — published by every write
   * through a wardrobe location (`lib/wardrobe/location.ts`). Collection-wide:
   * the browsers' lists and folder trees. What a chat's cast is *wearing* is
   * the `chats` topic's.
   */
  'wardrobe',
  /**
   * Storyteller rounds, scoped by *chat* id: a round opened, a bid landed, a
   * selection made, a round closed. The board re-reads the chat's round.
   */
  'storytellerRounds',
  /**
   * Custom-tool runs held for the operator (Pascal operator intervention),
   * scoped by *chat* id: a hold opened or settled. The dialog re-reads the
   * chat's pending holds.
   */
  'customToolInterventions',
  /**
   * Tool loops with no stream of their own (a Carina answerer, Brahma
   * consulted inline, a custom tool's researched consult), scoped by the run's
   * scope — a *chat* id, or `workbench`: a run opened, moved or ended. The log
   * re-reads the scope's runs (`lib/agent-runs/registry.ts`).
   */
  'agentRuns',
  /**
   * The installed theme list changed: an install (a theme draft's too), an
   * uninstall, or a reload of the themes, published by `themeRegistry`; or the
   * list of theme registries did (`lib/themes/registry-client.ts`).
   * Collection-wide. A draft install also bumps the draft's version, so the
   * drafts re-read too.
   */
  'themes',
  /**
   * Running histories: a history started or changed, a sweep filed an entry,
   * a filing reviewed, a proposal accepted, a scene closed. Collection-wide:
   * the history cards on project and group pages re-read.
   */
  'histories',
  /**
   * Instance-wide settings: a preference or a setting key of
   * `instance_settings`, or a text-replacement rule, published by their writers
   * (`lib/instance-settings/`, `TextReplacementRulesRepository`), an import's
   * and a restore's writes included. Never published for a `state` key.
   * Collection-wide: the settings cards save a nested object whole, so a window
   * that went on showing an old one would write it back (#1064).
   */
  'settings',
  /**
   * Connection, image and embedding profiles: one created, edited, deleted or
   * made the default (`DefaultableProfileRepository`). Collection-wide. The
   * usage counters, which move with every model call, do not publish.
   */
  'profiles',
  /**
   * The API key list: a key added, changed or deleted, an import's and Delete
   * All Data's writes included (`ConnectionProfilesRepository`). Collection-wide,
   * and like every topic it never carries the key. A key's last-used stamp does
   * not publish.
   */
  'apiKeys',
] as const;

export type RealtimeTopic = (typeof REALTIME_TOPICS)[number];

/**
 * A server→client invalidation hint.
 *
 * `at` is for debugging and log correlation only. Clients must not order,
 * dedupe, or expire on it — the server's clock is not the client's, and the
 * bus coalesces events anyway.
 */
export const RealtimeEventSchema = z.object({
  v: z.literal(1),
  /** A `queryKeys` namespace name, e.g. 'jobs', 'chats', 'autonomousRooms'. */
  topic: z.string(),
  /** Entity id, when the change is row-scoped rather than collection-wide. */
  id: z.string().optional(),
  /** Server ms timestamp — debugging/ordering only; clients must not depend on it. */
  at: z.number(),
});

export type RealtimeEvent = z.infer<typeof RealtimeEventSchema>;

/**
 * The first server→client frame: the server has accepted this socket.
 *
 * The server can only refuse a socket after the WebSocket handshake (a locked
 * instance, no session), so the browser's `open` event says nothing about
 * acceptance. This frame does, and a refused socket never receives it.
 */
export const RealtimeReadySchema = z.object({
  type: z.literal('ready'),
});

export type RealtimeReady = z.infer<typeof RealtimeReadySchema>;

/** The ready frame as the server sends it. */
export const REALTIME_READY_FRAME: RealtimeReady = { type: 'ready' };

/** The only client→server message: a keepalive, answered with `pong`. */
export const RealtimeClientMessageSchema = z.object({
  type: z.literal('ping'),
});

export type RealtimeClientMessage = z.infer<typeof RealtimeClientMessageSchema>;

/** The protocol version this build speaks. */
export const REALTIME_PROTOCOL_VERSION = 1;

/** The upgrade path, shared by the server dispatcher and the client hub. */
export const REALTIME_STREAM_PATH = '/api/v1/system/realtime/stream';
