/**
 * What a wipe does with every table of the three databases.
 *
 * Two operations wipe: Delete All Data (`delete-data`) and a replace restore,
 * before it writes the archive (`replace`). Both follow this record, and the
 * preview of Delete All Data counts by it. `lib/backup/restore/wipe.ts` is the
 * one place that carries it out.
 *
 * **A new table gets its rule here** in the change that adds it:
 * `wipe-plan.test.ts` compares the record with the schema snapshot and fails
 * for a table without a rule and for a rule without a table. A table that
 * speaks only of the person's data is `clear`. `keep` says why the rows
 * outlive the data.
 *
 * **The order counts.** Tables are cleared as listed, and a table that points
 * at another with a foreign key stands before it. Otherwise the cascade would
 * take its rows first, one lookup at a time, and its count would read zero.
 * The test holds this too.
 *
 * Pure data: no imports, no database.
 *
 * @module backup/restore/wipe-plan
 */

/** Which wipe is running. */
export type WipeKind = 'replace' | 'delete-data';

export type WipeDatabase = 'main' | 'mountIndex' | 'llmLogs';

export type WipeRule =
  /** Every row goes; with `only`, in that kind of wipe alone, and `reason` says why. */
  | { action: 'clear'; only?: undefined }
  | { action: 'clear'; only: WipeKind; reason: string }
  /** The rows that match `where` go. */
  | { action: 'clear-where'; where: string; reason: string }
  /** A full-text index with no content of its own, emptied by its own command. */
  | { action: 'clear-index' }
  /** No row goes. */
  | { action: 'keep'; reason: string };

const CLEAR: WipeRule = { action: 'clear' };

const USER_MADE: WipeRule = {
  action: 'clear-where',
  where: '"isBuiltIn" IS NOT 1',
  reason: 'the built-in templates belong to the app',
};

export const WIPE_PLAN: Record<WipeDatabase, Readonly<Record<string, WipeRule>>> = {
  main: {
    // Its rows name what is about to go, and a restore under the same ids
    // would let them run against the restored data.
    background_jobs: CLEAR,

    // The message index before the messages: the delete trigger looks each
    // message up in the map, and finds it empty.
    chat_messages_fts: { action: 'clear-index' },
    chat_messages_fts_map: CLEAR,
    chat_messages: CLEAR,

    // What hangs on a chat.
    chat_documents: CLEAR,
    chat_informs: CLEAR,
    chat_scene_closes: CLEAR,
    chat_wardrobe_history: CLEAR,
    chat_avatar_timeline: CLEAR,
    chat_disguise_timeline: CLEAR,
    conversation_annotations: CLEAR,
    conversation_chunks: CLEAR,
    history_sweep_cursors: CLEAR,
    memory_extraction_cursors: CLEAR,
    storyteller_rounds: CLEAR,
    terminal_sessions: CLEAR,
    chats: CLEAR,

    histories: CLEAR,
    history_filings: CLEAR,
    held_mail: CLEAR,
    memories: CLEAR,
    embedding_status: CLEAR,
    wardrobe_wear_stats: CLEAR,

    character_plugin_data: CLEAR,
    characters: CLEAR,
    projects: CLEAR,
    groups: CLEAR,
    tags: CLEAR,
    text_replacement_rules: CLEAR,

    prompt_templates: USER_MADE,
    roleplay_templates: USER_MADE,

    connection_profiles: CLEAR,
    image_profiles: CLEAR,
    tfidf_vocabularies: CLEAR,
    embedding_profiles: CLEAR,
    api_keys: {
      action: 'clear',
      only: 'delete-data',
      reason: 'a backup holds no keys, so a replace restore would have nothing to put in their place',
    },

    users: { action: 'keep', reason: 'the one user of the instance, which is not data of theirs' },
    instance_settings: {
      action: 'keep',
      reason:
        'settings, and the state keys that are facts of this database, outlive a wipe; in the same transaction the preference keys, and the summary copies still to be removed, go by `deleteInstancePreferences`, Delete All Data clears the facts of the data (`applyStateFacts`; a restore does it with the archive\'s own), and a replace marks its restore as unfinished',
    },
    plugin_configs: { action: 'keep', reason: 'the settings of installed plugins, which stay installed' },
    provider_models: { action: 'keep', reason: 'what the providers offer, fetched from them; nothing of the person' },
    help_docs: { action: 'keep', reason: 'the help pages belong to the app' },
    help_doc_chunks: { action: 'keep', reason: 'the help pages belong to the app' },
  },

  mountIndex: {
    doc_mount_chunks: CLEAR,
    doc_mount_blobs: CLEAR,
    doc_mount_documents: CLEAR,
    doc_mount_link_aliases: CLEAR,
    doc_mount_link_meta: CLEAR,
    doc_mount_link_subjects: CLEAR,
    doc_mount_file_links: CLEAR,
    doc_mount_files: CLEAR,
    doc_mount_folders: CLEAR,
    project_doc_mount_links: CLEAR,
    group_doc_mount_links: CLEAR,
    group_character_members: CLEAR,
    doc_mount_points: CLEAR,
  },

  llmLogs: {
    llm_logs: CLEAR,
    log_entries: CLEAR,
  },
};

/**
 * Retired tables of the main database that the current schema no longer has.
 * An instance whose migration to drop one is still waiting holds rows in it,
 * and they must not be read into the data that replaces what they came from.
 * (The retired files table is cleared by `clearLegacyFileRows`, which owns its
 * name and keeps the rows of archive bundles.)
 */
export const RETIRED_MAIN_TABLES: Readonly<Record<string, WipeRule>> = {
  wardrobe_items: CLEAR,
};
