/**
 * Restore preview: extract the archive, count what each entity would restore,
 * then clean up — without writing anything to the database or file storage.
 *
 * @module backup/restore/preview
 */

import path from 'path';
import type { RestoreSummary } from '../types';
import {
  parseBackupZip,
  cleanupDir,
} from './archive';
import { newerVersionOf } from '../newer-version';
import { partsLostByReplace } from '../unread-parts';
import { countChatMessages } from '../chat-rows';
import { listNpmPluginsInExtractedBackup } from './archive-guard';

/**
 * Previews what will be restored without actually restoring.
 * Extracts the zip to a temp directory, counts entities, then cleans up.
 */
export async function previewRestore(zipPath: string): Promise<RestoreSummary> {
  const { data, extractDir, rootFolder } = await parseBackupZip(zipPath);
  const rootPath = rootFolder ? path.join(extractDir, rootFolder) : extractDir;

  try {
    const totalMessages = data.chats.reduce((sum, chat) => sum + countChatMessages(chat.messages), 0);
    const newerVersion = newerVersionOf(data.manifest);
    const npmPluginNames = await listNpmPluginsInExtractedBackup(rootPath);
    // Stored files: the links the backup carries meta for; a backup made
    // before 4.18 carries no meta, so its files.json rows (less archive
    // bundles and backups, which parsing set apart) stand in. The files of
    // store-less projects' legacy directories become stored files too.
    const linkMetaCount = data.docMountLinkMeta?.length || 0;
    const files = (linkMetaCount > 0 ? linkMetaCount : (data.files?.length || 0)) + (data.legacyProjectFiles?.length || 0);

    return {
      characters: data.characters.length,
      chats: data.chats.length,
      messages: totalMessages,
      tags: data.tags.length,
      files,
      archiveBundles: data.archiveBundles?.length || 0,
      memories: data.memories.length,
      profiles: {
        connection: data.connectionProfiles.length,
        image: data.imageProfiles.length,
        embedding: data.embeddingProfiles.length,
      },
      templates: {
        prompt: data.promptTemplates.length,
        roleplay: data.roleplayTemplates.length,
      },
      providerModels: data.providerModels.length,
      projects: data.projects.length,
      groups: data.groups?.length || 0,
      llmLogs: data.llmLogs.length,
      pluginConfigs: data.pluginConfigs?.length || 0,
      chatSettings: data.chatSettings?.length || 0,
      wardrobeItems: data.wardrobeItems?.length || 0,
      npmPlugins: npmPluginNames.length,
      npmPluginNames,
      characterPluginData: data.characterPluginData?.length || 0,
      conversationAnnotations: data.conversationAnnotations?.length || 0,
      userInstalledThemes: 0, // Counted after zip extraction; not shown in preview
      chatDocuments: data.chatDocuments?.length || 0,
      chatInforms: data.chatInforms?.length || 0,
      instanceSettings: data.instanceSettings?.length || 0,
      embeddingStatus: data.embeddingStatus?.length || 0,
      conversationChunks: data.conversationChunks?.length || 0,
      tfidfVocabularies: data.tfidfVocabularies?.length || 0,
      docMountPoints: data.docMountPoints?.length || 0,
      docMountFolders: data.docMountFolders?.length || 0,
      docMountFiles: data.docMountFiles?.length || 0,
      docMountFileLinks: data.docMountFileLinks?.length || 0,
      docMountChunks: data.docMountChunks?.length || 0,
      docMountDocuments: data.docMountDocuments?.length || 0,
      docMountBlobs: data.docMountBlobs?.length || 0,
      projectDocMountLinks: data.projectDocMountLinks?.length || 0,
      groupDocMountLinks: data.groupDocMountLinks?.length || 0,
      groupCharacterMembers: data.groupCharacterMembers?.length || 0,
      docMountLinkAliases: data.docMountLinkAliases?.length || 0,
      docMountLinkMeta: data.docMountLinkMeta?.length || 0,
      docMountLinkSubjects: data.docMountLinkSubjects?.length || 0,
      textReplacementRules: data.textReplacementRules?.length || 0,
      wardrobeWear: data.wardrobeWear?.length || 0,
      wardrobeHistory: data.wardrobeHistory?.length || 0,
      avatarTimeline: data.avatarTimeline?.length || 0,
      disguiseTimeline: data.disguiseTimeline?.length || 0,
      heldMail: data.heldMail?.length || 0,
      logEntries: data.logEntries?.length || 0,
      // What the backup noted when it was made: worth reading before a replace.
      warnings: data.manifest?.warnings ?? [],
      // …and what a replace is refused for until the operator accepts it.
      unread: partsLostByReplace(data.manifest),
      // …and the newer version it takes, without which a replace is refused outright.
      ...(newerVersion ? { newerVersion } : {}),
    };
  } finally {
    await cleanupDir(extractDir);
  }
}
