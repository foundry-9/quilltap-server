/**
 * The parts of an instance that a backup reads from the repositories, by the
 * names a person is told when one of them is not in it.
 *
 * @module backup/backup-parts
 */

import { wipeKeeps } from './restore/wipe';
import type { BackupUnreadPart } from './types';

export interface BackupPart {
  /** The table, for the manifest. */
  name: string;
  /** One row, and several, as a sentence names them. */
  one: string;
  many: string;
  /** The part as a whole, when it could not be read. Default: `the <many>`. */
  whole?: string;
  /** Name the damaged rows by their ids: other rows hang on them. */
  namesIds?: true;
  /** Search data, made again from the rest. A backup without it says so, and a Replace does not ask. */
  derived?: true;
  /** What is missing when the database of the part is not open. Said once for all its parts. */
  database?: BackupUnreadPart;
}

const LOGS: BackupUnreadPart = { kind: 'llm-logs', contents: 'the LLM logs and The Log' };

export const PARTS = {
  characters: { name: 'characters', one: 'character', many: 'characters', whole: 'the characters, with their memories', namesIds: true },
  chats: { name: 'chats', one: 'chat', many: 'chats', whole: 'the chats, with their messages and all that belongs to them', namesIds: true },
  projects: { name: 'projects', one: 'project', many: 'projects', whole: 'the projects, with the files in their own folders', namesIds: true },
  groups: { name: 'groups', one: 'group', many: 'groups', namesIds: true },

  messages: { name: 'chat_messages', one: 'message', many: 'messages' },
  annotations: { name: 'conversation_annotations', one: 'conversation note', many: 'conversation notes' },
  chatDocuments: { name: 'chat_documents', one: 'open document', many: 'open documents' },
  informs: { name: 'chat_informs', one: 'inform', many: 'informs' },
  chunks: { name: 'conversation_chunks', one: 'search entry', many: 'search entries', derived: true },
  memories: { name: 'memories', one: 'memory', many: 'memories' },
  characterPluginData: { name: 'character_plugin_data', one: 'plugin record', many: 'plugin records' },
  cursors: {
    name: 'memory_extraction_cursors', one: 'record of how far a chat was read for memories', many: 'records of how far the chats were read for memories',
  },

  tags: { name: 'tags', one: 'tag', many: 'tags' },
  connectionProfiles: { name: 'connection_profiles', one: 'connection profile', many: 'connection profiles' },
  imageProfiles: { name: 'image_profiles', one: 'image profile', many: 'image profiles' },
  embeddingProfiles: { name: 'embedding_profiles', one: 'embedding profile', many: 'embedding profiles' },
  promptTemplates: { name: 'prompt_templates', one: 'prompt template', many: 'prompt templates' },
  roleplayTemplates: { name: 'roleplay_templates', one: 'roleplay template', many: 'roleplay templates' },
  providerModels: { name: 'provider_models', one: 'saved model of a provider', many: 'saved models of the providers' },
  pluginConfigs: { name: 'plugin_configs', one: 'plugin configuration', many: 'plugin configurations' },
  textReplacementRules: { name: 'text_replacement_rules', one: 'text replacement rule', many: 'text replacement rules' },

  histories: { name: 'histories', one: 'running history', many: 'running histories' },
  historySweepCursors: { name: 'history_sweep_cursors', one: 'record of how far a history has read a chat', many: 'records of how far the histories have read the chats' },
  historyFilings: { name: 'history_filings', one: 'history filing', many: 'history filings' },
  sceneCloses: { name: 'chat_scene_closes', one: 'record of a closed scene', many: 'records of the closed scenes' },

  wardrobeWear: { name: 'wardrobe_wear_stats', one: 'wardrobe wear record', many: 'wardrobe wear records' },
  wardrobeHistory: { name: 'chat_wardrobe_history', one: 'outfit history entry', many: 'outfit history entries' },
  avatarTimeline: { name: 'chat_avatar_timeline', one: 'portrait timeline entry', many: 'portrait timeline entries' },
  disguiseTimeline: { name: 'chat_disguise_timeline', one: 'disguise ledger row', many: 'disguise ledger rows' },
  heldMail: { name: 'held_mail', one: 'held letter', many: 'held letters' },

  llmLogs: { name: 'llm_logs', one: 'LLM log', many: 'LLM logs', database: LOGS },
  logEntries: { name: 'log_entries', one: 'line of The Log', many: 'lines of The Log', database: LOGS },

  tfidfVocabularies: { name: 'tfidf_vocabularies', one: 'search vocabulary', many: 'search vocabularies', derived: true },
  embeddingStatus: { name: 'embedding_status', one: 'embedding status record', many: 'embedding status records', derived: true },
} as const satisfies Record<string, BackupPart>;

export const SEARCH_DATA = 'This is search data, which can be made again from the rest';

/**
 * Why a Replace with a backup that lacks some of this part loses nothing for
 * good, as a sentence; null when it does. A table the wipe keeps is only
 * written over by a restore.
 */
export function noLossBecause(part: BackupPart): string | null {
  if (part.derived) return SEARCH_DATA;
  return wipeKeeps(part.name) ? 'Restoring the backup does not remove what is here' : null;
}
