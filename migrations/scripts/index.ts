/**
 * Migration Registry
 *
 * All migrations should be imported and exported here.
 * They are executed in dependency order as defined in each migration.
 *
 * This file was migrated from the qtap-plugin-upgrade plugin to run
 * during server startup before any requests are served.
 *
 * Only migrations introduced in version 2.7.0+ are included.
 * Legacy migrations from earlier versions have been removed since they
 * are only needed for upgrading from pre-2.7.0 installations.
 */

import type { Migration } from '../types';
// Web search decoupling
import { addUseNativeWebSearchFieldMigration } from './add-use-native-web-search-field';
// Mount points migration
import { createMountPointsMigration } from './create-mount-points';
// Fix missing storage keys
import { fixMissingStorageKeysMigration } from './fix-missing-storage-keys';
// Fix orphan PERSONA participants
import { fixOrphanPersonaParticipantsMigration } from './fix-orphan-persona-participants';
// Cleanup orphan file records
import { cleanupOrphanFileRecordsMigration } from './cleanup-orphan-file-records';
// LLM logs collection
import { addLLMLogsCollectionMigration } from './add-llm-logs-collection';
// SQLite initial schema
import { sqliteInitialSchemaMigration } from './sqlite-initial-schema';
// Centralized data directory migration
import { migrateToCentralizedDataDirMigration } from './migrate-to-centralized-data-dir';
// Per-project mount points
import { perProjectMountPointsMigration } from './per-project-mount-points';
// Folder entities migration
import { createFolderEntitiesMigration } from './create-folder-entities';
// Remove auth tables (single-user mode)
import { removeAuthTablesMigration } from './remove-auth-tables';
// Re-encrypt API keys after single-user migration
import { reencryptApiKeysMigration } from './reencrypt-api-keys';
// Add defaultImageProfileId to characters
import { addDefaultImageProfileFieldMigration } from './add-default-image-profile-field';
// Migrate user plugins to site plugins (single-user mode)
import { migrateUserPluginsToSiteMigration } from './migrate-user-plugins-to-site';
// Migrate site plugins to data directory
import { migrateSitePluginsToDataDirMigration } from './migrate-site-plugins-to-data-dir';
// Drop sync tables (sync functionality removed)
import { dropSyncTablesMigration } from './drop-sync-tables';
// Add tool settings fields to chats
import { addChatToolSettingsFieldsMigration } from './add-chat-tool-settings-fields';
// Add default tool settings fields to projects
import { addProjectToolSettingsFieldsMigration } from './add-project-tool-settings-fields';
// Create embedding tables for built-in TF-IDF provider
import { createEmbeddingTablesMigration } from './create-embedding-tables';
// Add state fields to chats and projects
import { addStateFieldsMigration } from './add-state-fields';
// Add autoDetectRng field to chat_settings
import { addAutoDetectRngFieldMigration } from './add-auto-detect-rng-field';
// Add compressionCache field to chats
import { addCompressionCacheFieldMigration } from './add-compression-cache-field';
// Add agent mode fields to chat_settings, characters, projects, and chats
import { addAgentModeFieldsMigration } from './add-agent-mode-fields';
// Add story backgrounds fields to chat_settings, chats, and projects
import { addStoryBackgroundsFieldsMigration } from './add-story-backgrounds-fields';
// Add imageProfileId field to chats (move from per-participant to per-chat)
import { addChatImageProfileFieldMigration } from './add-chat-image-profile-field';
// Add dangerous content handling fields
import { addDangerousContentFieldsMigration } from './add-dangerous-content-fields';
// Add chat-level danger classification fields
import { addChatDangerClassificationFieldsMigration } from './add-chat-danger-classification-fields';
// Fix chat updatedAt timestamps polluted by background jobs
import { fixChatUpdatedAtTimestampsMigration } from './fix-chat-updated-at-timestamps';
// Add aliases field to characters
import { addCharacterAliasesFieldMigration } from './add-character-aliases-field';
// Add pronouns field to characters
import { addCharacterPronounsFieldMigration } from './add-character-pronouns-field';
// Add clothingRecords field to characters
import { addCharacterClothingRecordsFieldMigration } from './add-character-clothing-records-field';
// Fix chat messageCount to only count visible message bubbles
import { fixChatMessageCountsMigration } from './fix-chat-message-counts';
// Add memory gate fields (reinforcement tracking, related links)
import { addMemoryGateFieldsMigration } from './add-memory-gate-fields';
// Migrate legacy JSONL file entries to SQLite
import { migrateLegacyJsonlFilesMigration } from './migrate-legacy-jsonl-files';
// Add missing columns to chat_messages and fix empty JSON strings
import { addChatMessageMissingColumnsMigration } from './add-chat-message-missing-columns';
// Normalize vector embedding storage to Float32 BLOBs
import { normalizeVectorStorageMigration } from './normalize-vector-storage';
// Add allowToolUse field to connection profiles
import { addProfileAllowToolUseFieldMigration } from './add-profile-allow-tool-use-field';
// Drop mount points system (S3 + mount point abstraction removed)
import { dropMountPointsMigration } from './drop-mount-points';
// Move LLM logs to separate database
import { moveLLMLogsToSeparateDbMigration } from './move-llm-logs-to-separate-db';
// Add fileStatus field to files table
import { addFileStatusFieldMigration } from './add-file-status-field';
// Restructure file storage from old users/{userId}/... layout to new flat layout
import { restructureFileStorageMigration } from './restructure-file-storage';
// Cleanup pass for file storage restructure (category dirs, thumbnails, .DS_Store)
import { restructureFileStorageCleanupMigration } from './restructure-file-storage-cleanup';
// Fix TEXT embeddings written back by update path (should be Float32 BLOBs)
import { fixTextEmbeddingsAfterUpdateMigration } from './fix-text-embeddings-after-update';
// Add sortIndex field to connection profiles for custom ordering
import { addConnectionProfileSortIndexMigration } from './add-connection-profile-sort-index';
// Drop encryption columns from api_keys (ciphertext → key_value, drop iv/authTag)
import { dropApiKeyEncryptionColumnsMigration } from './drop-api-key-encryption-columns';
// Decrypt API key values left as ciphertext after column rename
import { decryptApiKeyValuesMigration } from './decrypt-api-key-values';
// Drop pepper_vault table (encryption simplified)
import { dropPepperVaultMigration } from './drop-pepper-vault';
// Add whisper target field to chat_messages
import { addWhisperTargetFieldMigration } from './add-whisper-target-field';
// Add turn queue field to chats for server-side turn management
import { addTurnQueueFieldMigration } from './add-turn-queue-field';
// Add scene state tracking field to chats
import { addSceneStateFieldMigration } from './add-scene-state-field';
// Add help tools field to characters
import { addHelpToolsFieldMigration } from './add-help-tools-field';
// Add auto-lock settings field to chat_settings
import { addAutoLockSettingsFieldMigration } from './add-auto-lock-settings-field';
// Add chatType field to chats for help chat support
import { addChatTypeFieldMigration } from './add-chat-type-field';
// Create instance_settings table for instance-level configuration
import { createInstanceSettingsTableMigration } from './create-instance-settings-table';
// Migrate participant isActive boolean to status enum
import { migrateParticipantStatusFieldMigration } from './migrate-participant-status-field';
// Add isSilentMessage field to chat_messages
import { addSilentMessageFieldMigration } from './add-silent-message-field';
// Convert character scenario string to scenarios array
import { convertScenarioToScenariosMigration } from './convert-scenario-to-scenarios';
// Add defaultTimestampConfig field to characters
import { addCharacterTimestampConfigFieldMigration } from './add-character-timestamp-config-field';
// Add defaultScenarioId and defaultSystemPromptId fields to characters
import { addCharacterDefaultIdsFieldsMigration } from './add-character-default-ids-fields';
// Add scenarioText field to chats for persisting selected scenario content
import { addChatScenarioTextFieldMigration } from './add-chat-scenario-text-field';
// Add modelClass field to connection profiles for capability tier classification
import { addConnectionProfileModelClassFieldMigration } from './add-connection-profile-model-class-field';
// Add maxTokens field to connection profiles for budget-driven compression
import { addConnectionProfileMaxTokensFieldMigration } from './add-connection-profile-max-tokens-field';
// Fix memory timestamps to match source message timestamps
import { fixMemoryTimestampsFromSourceMigration } from './fix-memory-timestamps-from-source';
// Create wardrobe_items table for modular wardrobe system
import { createWardrobeItemsTableMigration } from './create-wardrobe-items-table';
// Add equippedOutfit field to chats for per-character outfit tracking
import { addEquippedOutfitFieldMigration } from './add-equipped-outfit-field';
// Add canDressThemselves and canCreateOutfits flags to characters
import { addCharacterWardrobeFlagsMigration } from './add-character-wardrobe-flags';
// Migrate existing clothing records to wardrobe_items table
import { migrateClothingRecordsToWardrobeMigration } from './migrate-clothing-records-to-wardrobe';
// Add pendingOutfitNotifications field to chats
import { addPendingOutfitNotificationsFieldMigration } from './add-pending-outfit-notifications-field';
// Add characterAvatars and avatarGenerationEnabled fields to chats
import { addCharacterAvatarsFieldsMigration } from './add-character-avatars-fields';
// Add defaultAvatarGenerationEnabled field to projects
import { addProjectAvatarGenerationDefaultMigration } from './add-project-avatar-generation-default';
// Create outfit_presets table and add archivedAt to wardrobe_items
import { createOutfitPresetsAndArchiveMigration } from './create-outfit-presets-and-archive';
// Convert all non-WebP, non-SVG images to WebP format
import { convertImagesToWebPMigration } from './convert-images-to-webp';
// Rename persona DB columns (personaLinks → partnerLinks, drop memories.personaId)
import { renamePersonaColumnsMigration } from './rename-persona-columns';
// Add narrationDelimiters field to roleplay_templates
import { addNarrationDelimitersFieldMigration } from './add-narration-delimiters-field';
// Migrate plugin roleplay templates to native built-in, rename annotationButtons to delimiters
import { migratePluginTemplatesToNativeMigration } from './migrate-plugin-templates-to-native';
// Add defaultImageProfileId to projects for project-level image profile default
import { addProjectDefaultImageProfileMigration } from './add-project-default-image-profile';
// Create character_plugin_data table for per-character per-plugin metadata
import { createCharacterPluginDataTableMigration } from './create-character-plugin-data-table';
// Add renderedMarkdown field to chats for Scriptorium conversation rendering
import { addRenderedMarkdownFieldMigration } from './add-rendered-markdown-field';
// Create conversation tables for Scriptorium (annotations + chunks)
import { createConversationTablesMigration } from './create-conversation-tables';
// Create help_docs table for runtime-embedded help documentation
import { createHelpDocsTableMigration } from './create-help-docs-table';
// Add document mode fields for Scriptorium Phase 3.5
import { addDocumentModeFieldsMigration } from './add-document-mode-fields';
// Add characterDocumentMountPointId field to characters
import { addCharacterDocumentMountPointFieldMigration } from './add-character-document-mount-point-field';
// Add readPropertiesFromDocumentStore field to characters
import { addReadPropertiesFromDocumentStoreFieldMigration } from './add-read-properties-from-document-store-field';
// Normalise all stored embeddings to unit length for fast cosine similarity
import { normalizeEmbeddingsUnitVectorsMigration } from './normalize-embeddings-unit-vectors';
// Add autoHousekeepingSettings column to chat_settings
import { addAutoHousekeepingSettingsFieldMigration } from './add-auto-housekeeping-settings-field';
// Add memoryExtractionLimits column to chat_settings
import { addMemoryExtractionLimitsFieldMigration } from './add-memory-extraction-limits-field';
// Add memoryExtractionConcurrency column to chat_settings
import { addMemoryExtractionConcurrencyFieldMigration } from './add-memory-extraction-concurrency-field';
// Move memory extraction knobs out of chat_settings into instance_settings
import { migrateExtractionKnobsToInstanceSettingsMigration } from './migrate-extraction-knobs-to-instance-settings';
// Add supportsImageUpload column to connection_profiles (per-profile vision capability)
import { addProfileSupportsImageUploadFieldMigration } from './add-profile-supports-image-upload-field';
// Add Lantern image alert columns to projects and chats
import { addLanternImageAlertFieldsMigration } from './add-lantern-image-alert-fields';
// Convert project file storage into per-project Scriptorium document stores
import { convertProjectFilesToDocumentStoresMigration } from './convert-project-files-to-document-stores';
// Add systemSender column to chat_messages for personified-feature announcements
import { addSystemSenderFieldMigration } from './add-system-sender-field';
// Add allowCrossCharacterVaultReads column to chats
import { addChatCrossCharacterVaultReadsFieldMigration } from './add-chat-cross-character-vault-reads-field';
// Drop file_permissions table (LLM write approval flow retired)
import { dropFilePermissionsMigration } from './drop-file-permissions';
// Add systemTransparency column to characters
import { addCharacterSystemTransparencyFieldMigration } from './add-character-system-transparency-field';
// Add officialMountPointId column to projects + backfill from `Project Files: <name>` stores
import { addProjectOfficialMountPointMigration } from './add-project-official-mount-point';
// Add compositionModeDefault column to chat_settings
import { addCompositionModeDefaultFieldMigration } from './add-composition-mode-default-field';
// Add compiledIdentityStacks column to chats (Phase H system-prompt precompile)
import { addCompiledIdentityStacksFieldMigration } from './add-compiled-identity-stacks-field';
// Add hostEvent column to chat_messages (per-character Librarian summaries)
import { addHostEventFieldMigration } from './add-host-event-field';
// Add systemKind column to chat_messages (Salon collapsed-bar labels)
import { addSystemKindFieldMigration } from './add-system-kind-field';
// Backfill memories.aboutCharacterId via name-presence heuristic
import { alignAboutCharacterIdMigration } from './align-about-character-id';
// Re-run aboutCharacterId alignment with the holder-dominance tiebreaker
import { alignAboutCharacterIdV2Migration } from './align-about-character-id-v2';
// Add identity field to characters table
import { addCharacterIdentityFieldMigration } from './add-character-identity-field';
// Add manifesto field to characters table
import { addCharacterManifestoFieldMigration } from './add-character-manifesto-field';
// Add archive fields to characters for tombstone support
import { addCharacterArchiveFieldsMigration } from './add-character-archive-fields';
// Re-absorb leftover project files into database-backed official store
import { reabsorbLeftoverProjectFilesMigration } from './reabsorb-leftover-project-files';
// Relink legacy files.storageKey rows to mount-blob shims (Stage-1 follow-up)
import { relinkFilesToMountBlobsMigration } from './relink-files-to-mount-blobs';
// Add requestHashes column to llm_logs (cache-stability instrumentation)
import { addLLMLogsRequestHashesColumnMigration } from './add-llm-logs-request-hashes-column';
// Add rawProviderUsage column to llm_logs (Layer-1 raw-usage snapshot)
import { addLLMLogsRawProviderUsageColumnMigration } from './add-llm-logs-raw-provider-usage-column';
import { addLLMLogsAutonomousRunIdColumnMigration } from './add-llm-logs-autonomous-run-id-column';
// Add summarization-gate tracking columns to chats (triple-gate Phase 2)
import { addSummarizationGateFieldsMigration } from './add-summarization-gate-fields';
// Add summaryAnchor column to chat_messages (whisper anchoring Phase 3c)
import { addSummaryAnchorFieldMigration } from './add-summary-anchor-field';
// Add summaryAnchorMessageIds column to chats (edit-aware invalidation Phase 4)
import { addSummaryAnchorMessageIdsFieldMigration } from './add-summary-anchor-message-ids-field';
// Add truncateToDimensions + normalizeL2 columns to embedding_profiles (Matryoshka)
import { addEmbeddingProfileTruncationFieldsMigration } from './add-embedding-profile-truncation-fields';
// Apply Matryoshka truncation to existing stored vectors so they match the active profile
import { applyEmbeddingProfileTruncationMigration } from './apply-embedding-profile-truncation';
// Terminal sessions table for in-chat terminal feature
import { addTerminalSessionsTableMigration } from './add-terminal-sessions-table';
// Terminal Mode fields on chats (split-pane persistence)
import { addTerminalModeFieldsMigration } from './add-terminal-mode-fields';
// Add componentItemIds column to wardrobe_items (composite items)
import { addWardrobeComponentItemIdsMigration } from './add-wardrobe-component-item-ids-v1';
// Migrate outfit_presets rows into composite wardrobe_items
import { migrateOutfitPresetsToCompositesMigration } from './migrate-outfit-presets-to-composites-v1';
// Convert chats.equippedOutfit slot values from UUID|null to UUID[]
import { convertEquippedOutfitToArraysMigration } from './convert-equipped-outfit-to-arrays-v1';
// Drop the outfit_presets table (after backup snapshot)
import { dropOutfitPresetsTableMigration } from './drop-outfit-presets-table-v1';
// Drop the wardrobe_items table (after backup snapshot; gated on vault population)
import { dropWardrobeItemsTableMigration } from './drop-wardrobe-items-table-v1';
// Provision the global Lantern Backgrounds mount point
import { provisionLanternBackgroundsMountMigration } from './provision-lantern-backgrounds-mount';
// Move _general/story-backgrounds/ and root _general/generated_*.webp into Lantern Backgrounds mount
import { migrateGeneralStoryBackgroundsToMountMigration } from './migrate-general-story-backgrounds-to-mount';
// Move character avatars off _general/ into each character's vault under images/
import { migrateCharacterAvatarsToVaultsMigration } from './migrate-character-avatars-to-vaults';
// Provision the global Quilltap Uploads mount point
import { provisionUserUploadsMountMigration } from './provision-user-uploads-mount';
// Sweep any remaining files under _general/ into the Quilltap Uploads mount
import { migrateRemainingGeneralToUploadsMigration } from './migrate-remaining-general-to-uploads';
// Provision the global Quilltap General mount point (houses general Scenarios/)
import { provisionGeneralMountMigration } from './provision-general-mount';
// Add customAnnouncer column to chat_messages (Insert Announcement composer button)
import { addCustomAnnouncerFieldMigration } from './add-custom-announcer-field';
// Add transport column to connection_profiles + pendingExternalPrompt/Attachments columns to chat_messages (The Courier)
import { addCourierTransportFieldsMigration } from './add-courier-transport-fields';
// Add Courier delta-mode column to connection_profiles + courierCheckpoints to chats + pendingExternalPromptFull to chat_messages
import { addCourierDeltaFieldsMigration } from './add-courier-delta-fields';
// Add commonplaceSceneCache column to chats for per-target scene-state diffing
import { addCommonplaceSceneCacheMigration } from './add-commonplace-scene-cache';
// Split doc_mount_files into content + link rows; rekey chunks to linkId
import { addDocMountFileLinksMigration } from './add-doc-mount-file-links';
// Add uncensoredImageDescriptionProfileId column to chat_settings (Phase 2 photos)
import { addUncensoredImageDescriptionProfileFieldMigration } from './add-uncensored-image-description-profile-field';
// Photo gallery Phase 3: mirror CHARACTER-tagged images into each character's vault photos/ folder + atomic cutover
import { migrateCharacterPhotosToVaultMigration } from './migrate-character-photos-to-vault';
// Add opaqueContent column to chat_messages (per-chat opaque-anywhere Staff voicing)
import { addOpaqueContentFieldMigration } from './add-opaque-content-field';
// Repair drifted folderId on doc_mount_file_links rows
import { repairDocMountFileLinkFolderIdsMigration } from './repair-doc-mount-file-link-folderids';
// Add reinforcedImportance index on memories (CLI default sort)
import { addMemoriesReinforcedImportanceIndexMigration } from './add-memories-reinforced-importance-index-v1';
// Scrub dangling relatedMemoryIds left by historical deletion paths
import { repairDanglingRelatedMemoryEdgesV1Migration } from './repair-dangling-related-memory-edges-v1';
// Add pseudoToolMode column to connection_profiles (selects native/simple-json/text-block pseudo-tool surface)
import { addPseudoToolModeFieldMigration } from './add-pseudo-tool-mode-field';
// Reconcile files.mimeType/size with the mount blob (bridges transcode bitmaps to WebP; the FileEntry must reflect what is on disk)
import {
  repairFilesMimeAndSizeFromMountBlobMigration,
  // Files: mimeType / size realigned after the 4.10 blob re-encode left them stale
  repairFilesMimeAndSizeFromMountBlobV2Migration,
} from './repair-files-mime-and-size-from-mount-blob';
// Recompute doc_mount_blobs.sha256 from stored bytes; upload paths recorded input-bytes hash instead of stored-bytes hash
import { repairMountBlobSha256FromBytesMigration } from './repair-mount-blob-sha256-from-bytes';
// Per-chat Concierge override (Safe/Flagged/Off-duty tri-state)
import { addChatConciergeOverrideMigration } from './add-chat-concierge-override';
// Widen conciergeOverride to admit 'UNCENSORED' (four-state Concierge control)
import { widenConciergeOverrideDomainMigration } from './widen-concierge-override-domain';
// Add composerSpellcheck column to chat_settings (Composer spellcheck toggle)
import { addComposerSpellcheckFieldMigration } from './add-composer-spellcheck-field';
// Add text_replacement_rules table (Layer 1.5 composer text-replacement rules)
import { addTextReplacementRulesTableMigration } from './add-text-replacement-rules-table';
// Salon Inform: chat_informs table (out-of-character passages handed to LLM seats)
import { addChatInformsTableMigration } from './add-chat-informs-table';
import { clearScenarioSeededChatSummariesMigration } from './clear-scenario-seeded-chat-summaries';
import { recompressOversizedMountBlobsMigration } from './recompress-oversized-mount-blobs';
import { compressLlmLogPayloadsMigration } from './compress-llm-log-payloads';
import { compressConversationChunkContentMigration } from './compress-conversation-chunk-content';
import { createChatMessageFtsMigration } from './create-chat-message-fts';
import { compressChatMessageTextMigration } from './compress-chat-message-text';
// Concierge refusal ledger: moderationRefusalCount / lastModerationRefusalAt on chats
import { addChatRefusalLedgerMigration } from './add-chat-refusal-ledger';
import { addChatConciergeModeMigration } from './add-chat-concierge-mode';
// Concierge phase 4: the Concierge's own settings object, and the legacy override column dropped
import { addConciergeSettingsMigration } from './add-concierge-settings';
import { dropChatConciergeOverrideMigration } from './drop-chat-concierge-override';
// Scriptorium: transcripts rendered on demand; drop the stored copy
import { dropChatRenderedMarkdownMigration } from './drop-chat-rendered-markdown';
import { addChatInformsPermanentMigration } from './add-chat-informs-permanent';
// The running history and scene closes: histories, sweep cursors, filings, the close ledger
import { addHistoryAndSceneCloseTablesMigration } from './add-history-and-scene-close-tables';
// Scriptorium: chunks holding a whisper re-embedded from the room's view (#698)
import { reembedWhisperConversationChunksMigration } from './reembed-whisper-conversation-chunks-v1';
// Remove the cleartext snapshot the outfit-presets table drop left on disk (#752)
import { removeOutfitPresetsSnapshotMigration } from './remove-outfit-presets-snapshot-v1';
// Remove the cleartext snapshot the wardrobe-items table drop left on disk, unless it may be the only copy of a wardrobe (#752)
import { removeWardrobeItemsSnapshotMigration } from './remove-wardrobe-items-snapshot-v1';
// Drop an empty wardrobe_items table a lazy table ensure re-created after its drop (#766)
import { dropResurrectedWardrobeItemsTableMigration } from './drop-resurrected-wardrobe-items-table-v1';
// Drop empty characters/chats columns an add-column migration put back after their drop (#767)
import { dropResurrectedColumnsMigration } from './drop-resurrected-columns-v1';
// Rebuild the group join tables with the NOT NULL id a new instance has (#767)
import { rebuildGroupJoinTablesNotNullIdMigration } from './rebuild-group-join-tables-not-null-id-v1';
// Rebuild tables whose columns differ from a new instance's, respell indexes, drop quilltap_meta and idx_doc_mount_folders_mp
import { normalizeUpgradedSchemaMigration } from './normalize-upgraded-schema-v1';
// Scriptorium: standalone .svg blobs in database stores become text documents (#768)
import { convertSvgBlobsToDocumentsMigration } from './convert-svg-blobs-to-documents-v1';
// Connection profiles: capability and modelClassSource, and derived classes re-derived (#776)
import { addProfileCapabilityFieldsMigration } from './add-profile-capability-fields-v1';
// The Courier: chat_messages.pendingExternalDelivery, the informs and mail alerts a parked turn owes (#870)
import { addCourierPendingDeliveryFieldMigration } from './add-courier-pending-delivery-field-v1';
// wardrobe_wear_stats: the createdAt index an upgraded instance could lack (#987)
import { addWardrobeWearStatsCreatedAtIndexMigration } from './add-wardrobe-wear-stats-created-at-index-v1';
// Scriptorium: links and folders whose folder row was deleted from under them are filed again by path (#1110)
import { repairDocMountMissingFolderRefsMigration } from './repair-doc-mount-missing-folder-refs-v1';
// Scriptorium: annotations record the seat that wrote them, and are keyed by it (#1017)
import { addAnnotationParticipantIdMigration } from './add-annotation-participant-id-v1';
// Scriptorium: Markdown files kept in the database are closed to characters as their frontmatter asks
import { closeHeldMarkdownByFrontmatterMigration } from './close-held-markdown-by-frontmatter-v1';
// Scriptorium: text files that are not Markdown are closed to characters where their own frontmatter says so
import { closeOtherTextByFrontmatterMigration } from './close-other-text-by-frontmatter-v1';
// Main database: the createdAt indexes that only a used table had
import { addCreatedAtIndexesMigration } from './add-created-at-indexes-v1';
// Main database: chats imported before 5.1 are dated by their own lines
import { dateImportedChatSeatsMigration } from './date-imported-chat-seats-v1';
// chat_messages.drewOnClosedFile (lines written after a file closed to embedding was read)
import { addDrewOnClosedFileFieldMigration } from './add-drew-on-closed-file-field-v1';
// Impersonated lines: impersonationVoiceRewrite (on/off) → impersonationVoiceMode (off / ask / always)
import { impersonationVoiceModeMigration } from './impersonation-voice-mode';
// Add textReplacementsEnabled column to chat_settings (Layer 1.5 master toggle)
import { addTextReplacementsEnabledFieldMigration } from './add-text-replacements-enabled-field';
// 4.6 character vault cutover: move every content field into the vault and drop the DB columns
import { cutoverCharactersToVaultMigration } from './cutover-characters-to-vault';
// 4.7 project store cutover: move every project field into its official store and drop the DB columns (incl. userId)
import { cutoverProjectsToStoreMigration } from './cutover-projects-to-store';
// Groups: slim groups table (main DB)
import { createGroupsTableMigration } from './create-groups-table';
// Groups: join tables — group_doc_mount_links + group_character_members (mount-index DB)
import { createGroupJoinTablesMigration } from './create-group-join-tables';
// 4.6 private character rooms: schema substrate for autonomous-room runs and scheduling
import { addAutonomousRoomsFieldsMigration } from './add-autonomous-rooms-fields';
// 4.6 turn rotation: persist spokenThisCycle so user characters can join the rotation
import { addSpokenThisCycleFieldMigration } from './add-spoken-this-cycle-field';
// Aurora Core whisper: per-chat + per-character override columns
import { addCoreWhisperFieldsMigration } from './add-core-whisper-fields';
// Aurora Core whisper: global-default column on chat_settings (companion to the override columns above)
import { addCoreWhisperSettingsFieldMigration } from './add-core-whisper-settings-field';
// 4.6 private character rooms: runPausedAt for resume-excludes-paused-time wall-clock accounting
import { addAutonomousRunPausedAtMigration } from './add-autonomous-run-paused-at';
// 4.6 private character rooms: runPausedAccumMs so wall-clock excludes paused time without shifting runStartedAt
import { addAutonomousRunPausedAccumMigration } from './add-autonomous-run-paused-accum';
// Drop the dead singular scenario column from characters (legacy of the scenarios[] array)
import { dropCharacterScenarioColumnMigration } from './drop-character-scenario-column';
// Thinking display: reasoningContent + reasoningSegments columns on chat_messages
import { addChatMessageReasoningColumnsMigration } from './add-chat-message-reasoning-columns';
import { addAnswerConfirmationColumnsMigration } from './add-answer-confirmation-columns';
// Thinking display: showThinking column on chats + thinkingDisplay column on chat_settings
import { addThinkingDisplayFieldsMigration } from './add-thinking-display-fields';
// Add autoScrollOnResponseComplete column to chat_settings (Salon auto-scroll toggle)
import { addAutoScrollOnResponseCompleteFieldMigration } from './add-auto-scroll-on-response-complete-field';
// 4.6 private character rooms: budgetExcludeCacheHits column on chats (optional all-tokens budget mode)
import { addAutonomousBudgetCacheModeMigration } from './add-autonomous-budget-cache-mode';
// 4.6 private character rooms: runMilestonesAnnounced column on chats (per-run pacing-nudge bitmask)
import { addAutonomousRunMilestonesMigration } from './add-autonomous-run-milestones';
// Carina (inline LLM queries): canBeCarina answerer flag on characters
import { addCarinaFlagMigration } from './add-carina-flag-v1';
// Carina (inline LLM queries): carinaMeta provenance column on chat_messages
import { addCarinaMessageMetaMigration } from './add-carina-message-meta-v1';
// Pascal the Croupier (custom pseudo-tools): pascalMeta roll-record column on chat_messages
import { addPascalMessageMetaMigration } from './add-pascal-message-meta-v1';
// RP formatting overhaul: add kind discriminant (wrap/linePrefix) to template delimiters
import { rpDelimiterKindsMigration } from './rp-delimiter-kinds-v1';
// Brahma Console: consoleConnectionProfileId column on chats (per-chat model selection)
import { addConsoleConnectionProfileFieldMigration } from './add-console-connection-profile-field';
// Unique connection-profile names: de-dup + unique index on (userId, lower(trim(name)))
import { addConnectionProfileUniqueNameIndexMigration } from './add-connection-profile-unique-name-index';
// Scriptorium per-document policy: allowEmbed / allowCharacterRead / allowCharacterWrite columns + frontmatter backfill
import { addDocMountFilePolicyFlagsMigration } from './add-doc-mount-file-policy-flags';
// Commonplace recall anti-repetition: commonplaceRecallHistory ring-buffer column on chats
import { addCommonplaceRecallHistoryMigration } from './add-commonplace-recall-history';
// "Nothing to add" turn-skipping: turnSkippingEnabled toggle column on chats
import { addTurnSkippingFieldMigration } from './add-turn-skipping-field';
// DB size reduction: re-pack stored embeddings as int8 (self-describing quantized format)
import { quantizeEmbeddingsMigration } from './quantize-embeddings';
// Pascal's custom pseudo-tools: customTools toggle column on chat_settings
import { addCustomToolsFieldMigration } from './add-custom-tools-field';
// Episodic recall overhaul: occurredAt/narrativeTime/entities/kind on memories + chats.timelineMode
import { addEpisodicMemoryFieldsMigration } from './add-episodic-memory-fields';
// Story clock: backfill timestampConfig.fictionalBaseRealTime so fictional clocks advance
import { anchorFictionalClockBaseMigration } from './anchor-fictional-clock-base';
// Scriptorium hard links: linkGroupId column on doc_mount_file_links + orphaned-content sweep
import { addDocMountLinkGroupsMigration } from './add-doc-mount-link-groups';
// The Almanack: connectionProfileId + imageProfileId attribution columns on llm_logs
import { addLLMLogsProfileColumnsMigration } from './add-llm-logs-profile-columns';

import { addComposerEmojiFieldMigration } from './add-composer-emoji-field';
import { addComposerUnicodeFieldMigration } from './add-composer-unicode-field';
import { addSmartTypographySettingsFieldMigration } from './add-smart-typography-settings-field';
import { createHelpDocChunksTableMigration } from './create-help-doc-chunks-table';
// Per-profile multi-character [Name] turn anchor: multiCharacterPrefill column on connection_profiles
import { addProfileMultiCharacterPrefillFieldMigration } from './add-profile-multi-character-prefill-field';
// Turn that anchor off on profiles that run a thinking turn (bugs 68, 85)
import { retirePrefillOnThinkingProfilesMigration } from './retire-prefill-on-thinking-profiles';
// Provider fallback chains: fallbackProfileId + allowTierFallback on connection_profiles
import { addProfileFallbackFieldsMigration } from './add-profile-fallback-fields';
import { recomputeChatLastMessageAtMigration } from './recompute-chat-last-message-at';
import { collapseDuplicateFoldersMigration } from './collapse-duplicate-folders';
// files.sha256 must name the bytes on disk, not the pre-transcode input (bug 117)
import {
  realignFileEntrySha256Migration,
  // Files: sha256 realigned again for generated images that took the provider's raw-bytes hash
  realignFileEntrySha256V2Migration,
} from './realign-file-entry-sha256';
// The [Name] prefill off on profiles reaching Claude through another provider
import { retirePrefillOnGatewayClaudeProfilesMigration } from './retire-prefill-on-gateway-claude-profiles';
import { addCharacterMemoryEditFlagMigration } from './add-character-memory-edit-flag-v1';
import { splitProfileUsageCountersMigration } from './split-profile-usage-counters-v1';
// Chat settings: drop the unused sidebarWidth column
import { dropChatSettingsSidebarWidthMigration } from './drop-chat-settings-sidebar-width-v1';
// Autonomous rooms: chats.runSpendUSD (the run's estimated spend, for the spend cap)
import { addAutonomousRunSpendMigration } from './add-autonomous-run-spend-v1';
// Chat settings: the timezone column the instance default time zone never had
import { addChatSettingsTimezoneMigration } from './add-chat-settings-timezone-v1';
import { addChatWebSearchProviderMigration } from './add-chat-web-search-provider-v1';
import { resetDefaultMultiCharacterPrefillMigration } from './reset-default-multi-character-prefill-v1';
// Profiles: one default per kind, the one already in use (#512)
import { repairDuplicateDefaultProfilesMigration } from './repair-duplicate-default-profiles-v1';
// Chat messages: delete the unread context-summary rows (4.17 data-model leftovers, Phase 4)
import { deleteContextSummaryRowsMigration } from './delete-context-summary-rows-v1';
// Characters, chats, users: drop the dead columns (4.17 data-model leftovers, Phase 5)
import { dropCharacterDefaultRoleplayTemplateMigration } from './drop-character-default-roleplay-template-v1';
import { dropChatShowSystemEventsOverrideMigration } from './drop-chat-show-system-events-override-v1';
import { dropUsersAuthColumnsMigration } from './drop-users-auth-columns-v1';
// Instance settings: fold the chat_settings row into instance_settings keys (4.17 settings spec, Phase 3)
import { foldChatSettingsIntoInstanceSettingsMigration } from './fold-chat-settings-into-instance-settings-v1';
// Owner rows: give rows saved under a retired user id to the single user (4.17 data-model leftovers, Phase 7)
import { rehomeRetiredUserRowsMigration } from './rehome-retired-user-rows-v1';
import { addProfileUniqueNameIndexesMigration } from './add-profile-unique-name-indexes-v1';
// Files: drop the legacy folders table nothing reads (4.17 file identity, Phase 2)
import { dropLegacyFoldersTableMigration } from './drop-legacy-folders-table-v1';
// Files: stored references re-addressed to link ids, with aliases for the retired ids (4.17 file identity, Phase 4)
import { retargetFileReferencesToLinksMigration } from './retarget-file-references-to-links-v1';
// Background jobs: avatar refreshes held for the next turn get the HELD status (#598)
import { convertHeldAvatarJobsToHeldStatusMigration } from './convert-held-avatar-jobs-to-held-status-v1';
// Instance settings: drop the chat_settings table the 4.17 fold froze (4.17 settings spec, Phase 7)
import { dropChatSettingsTableMigration } from './drop-chat-settings-table-v1';
// Files: copy each files row's metadata beside its document-store link (link meta and subjects)
import { copyFileMetadataBesideLinksMigration } from './copy-file-metadata-beside-links-v1';
// Files: move each files row's caption, project and re-filed folder onto its link; archive bundles get sidecars
import { moveFileRowFactsOntoLinksMigration } from './move-file-row-facts-onto-links-v1';
// Files: drop the retired files table once every row is accounted for
import { dropFilesTableMigration } from './drop-files-table-v1';
// Message route trail: routeTrail column on chat_messages (every model tried, in order)
import { addRouteTrailMessageColumnMigration } from './add-route-trail-message-column-v1';
// Fixed rotation: cycleOrderParticipantIds column on chats (the cycle's drawn speaking order)
import { addCycleOrderColumnMigration } from './add-cycle-order-column-v1';
// Generated images: clear the "Story background for: …" / "— wardrobe portrait" labels stored as descriptions (bug 132)
import { clearGeneratedImagePlaceholderDescriptionsMigration } from './clear-generated-image-placeholder-descriptions';
// Impersonated lines in the character's own voice: impersonationVoiceRewrite toggle column on chat_settings
import { addImpersonationVoiceRewriteFieldMigration } from './add-impersonation-voice-rewrite-field';
import { addTranscriptVersionColumnMigration } from './add-transcript-version-column-v1';
import { addFileGenerationKeyColumnMigration } from './add-file-generation-key-column-v1';
import { collapseDuplicateAvatarRollsMigration } from './collapse-duplicate-avatar-rolls-v1';
// Wardrobe wear ledger: wardrobe_wear_stats table, then a one-time seed from current outfits
import { addWardrobeWearStatsTableMigration } from './add-wardrobe-wear-stats-table-v1';
import { seedWardrobeWearStatsMigration } from './seed-wardrobe-wear-stats-v1';
// Wardrobe item images: chat_settings.wardrobeImageSettings (the designated image profile)
import { addWardrobeImageSettingsFieldMigration } from './add-wardrobe-image-settings-field-v1';
// Memory consolidation and tiers: hot/cold tier + digest bookkeeping on memories, fold-grain OTHER watermark on chats
import { addMemoryTiersMigration } from './add-memory-tiers-v1';
// Memory: supersededAt, the cold-retention clock that link rewrites cannot reset (bug 225)
import { addMemorySupersededAtMigration } from './add-memory-superseded-at-v1';
// Scenarios from anywhere: chats.scenarioSource / scenarioNotes (where each chat's scene was found)
import { addChatScenarioSourceMigration } from './add-chat-scenario-source-v1';
// Memory: the fold-time episode pass watermark (bug 207)
import { addEpisodeExtractionWatermarkMigration } from './add-episode-extraction-watermark-v1';
// Memory: recompute reinforcedImportance with the count-1-equals-importance formula (bug 216)
import { recomputeReinforcedImportanceMigration } from './recompute-reinforced-importance-v1';
import { rezoneLegacyMemoryOccurredAtMigration } from './rezone-legacy-memory-occurred-at-v1';
// Memory: event time re-derived from the source message where the 4.9 backfill fell back to the write time (#739)
import { repairMemoryOccurredAtFromSourceMigration } from './repair-memory-occurred-at-from-source-v1';
// Memory: partial supersededById index for the delete chokepoint's digest scrub
import { addMemoriesSupersededByIndexMigration } from './add-memories-superseded-by-index-v1';
// Memory: housekeeping settings into instance_settings.memoryMaintenance; dead knobs dropped (refactor phase A)
import { moveMemoryMaintenanceSettingsMigration } from './move-memory-maintenance-settings-v1';
import { retireMemoryVectorEntriesMigration } from './retire-memory-vector-entries-v1';
// Memory: extraction cursors table; fold-pass watermark columns dropped (refactor phase D)
import { addMemoryExtractionCursorsMigration } from './add-memory-extraction-cursors-v1';
import { dropInterCharacterMemoryJobsMigration } from './drop-inter-character-memory-jobs-v1';
import { addTfidfTextShapeVersionMigration } from './add-tfidf-text-shape-version-v1';
// Memory: MEMORY_HOUSEKEEPING / MEMORY_CONSOLIDATION folded into MEMORY_MAINTENANCE (refactor phase F)
import { dropHousekeepingConsolidationJobsMigration } from './drop-housekeeping-consolidation-jobs-v1';
// Pascal trigger phrases: customToolTriggers toggle column on chat_settings
import { addCustomToolTriggersFieldMigration } from './add-custom-tool-triggers-field';
// Pascal operator intervention: customToolIntervention toggle column on chat_settings
import { addCustomToolInterventionFieldMigration } from './add-custom-tool-intervention-field';
// Composer slash commands: composerSlashCommands toggle column on chat_settings
import { addComposerSlashCommandsFieldMigration } from './add-composer-slash-commands-field';
// Composer document references: composerDocReferences toggle column on chat_settings
import { addComposerDocReferencesFieldMigration } from './add-composer-doc-references-field';
import { addChatWardrobeHistoryTableMigration } from './add-chat-wardrobe-history-table-v1';
import { seedChatWardrobeHistoryMigration } from './seed-chat-wardrobe-history-v1';
import { addChatWardrobeHistoryToolNameMigration } from './add-chat-wardrobe-history-tool-name-v1';
import { addChatEquippedInventoryMigration } from './add-chat-equipped-inventory-v1';
import { addCharacterInventoryFlagMigration } from './add-character-inventory-flag-v1';
import { addTerminalSessionGeometryMigration } from './add-terminal-session-geometry-v1';
import { addMemoryKeystoneMigration } from './add-memory-keystone-v1';
import { addStorytellerModeMigration } from './add-storyteller-mode-v1';
import { addLLMLogsStorytellerRoundIdColumnMigration } from './add-llm-logs-storyteller-round-id-column';
// Novel template: roleplay_templates.unmarkedStyle / markdownAsterisks
import { addRoleplayTemplateUnmarkedFieldsMigration } from './add-roleplay-template-unmarked-fields-v1';
import { stripAnthropicSamplingParametersMigration } from './strip-anthropic-sampling-parameters-v1';
// Global search: drop Staff messages and announcement bubbles from the message index (#121)
import { reindexChatMessageFtsCharacterOnlyMigration } from './reindex-chat-message-fts-character-only';
// Deus Ex Machina: chat_messages.isEstablishedFact (operator lines posted as established fact)
import { addEstablishedFactFieldMigration } from './add-established-fact-field-v1';
// Vision input cap: connection_profiles.maxImagesPerRequest
import { addProfileMaxImagesPerRequestMigration } from './add-profile-max-images-per-request-v1';
// Tool-result elision window: connection_profiles.toolResultVerbatimTurns
import { addProfileToolResultVerbatimTurnsMigration } from './add-profile-tool-result-verbatim-turns-v1';
import { addChatAvatarTimelineTableMigration } from './add-chat-avatar-timeline-table-v1';
import { addChatOpeningStateMigration } from './add-chat-opening-state-v1';
import { rekeyBuiltInRoleplayTemplatesMigration } from './rekey-built-in-roleplay-templates-v1';
import { backfillDeadJobCompletedAtMigration } from './backfill-dead-job-completed-at-v1';
import { symmetrizeMemoryLinksMigration } from './symmetrize-memory-links-v1';
// Brahma Console Writing Assistant: consoleMode + consoleContext on chats
import { addConsoleWritingAssistantFieldsMigration } from './add-console-writing-assistant-fields';
import { addCalliopeThemeDraftFieldMigration } from './add-calliope-theme-draft-field';
// Files: generationModeration (how a generated picture's provider came to draw it)
import { addFileGenerationModerationColumnMigration } from './add-file-generation-moderation-column-v1';
// Dynamic backgrounds: chat_settings.dynamicBackgrounds (the page-background collage)
import { addDynamicBackgroundsSettingsFieldMigration } from './add-dynamic-backgrounds-settings-field-v1';
// Provider models: one row per (provider, modelType, modelId, baseUrl), unique-indexed (#414)
import { collapseDuplicateProviderModelsMigration } from './collapse-duplicate-provider-models-v1';
// Chat documents: one row per document per chat, the store compared through COALESCE (#414)
import { collapseDuplicateChatDocumentsMigration } from './collapse-duplicate-chat-documents-v1';
// Files: the document-store link a mount-blob row's write created (#401)
import { addFilesMountLinkIdMigration } from './add-files-mount-link-id-v1';
// Document stores: the loose _general/ files moved into the Quilltap General store (#402)
import { moveGeneralDocFilesToStoreMigration } from './move-general-doc-files-to-store-v1';
import { addChatDisguiseTimelineTableMigration } from './add-chat-disguise-timeline-table-v1';
import { addHeldMailTableMigration } from './add-held-mail-table-v1';
// Disguises: a characterId index on chat_disguise_timeline (per-character reads and deletes)
import { addChatDisguiseTimelineCharacterIndexMigration } from './add-chat-disguise-timeline-character-index-v1';
// Avatar configuration cache: keys become the prompt alone (no image profile or model)
import { rekeyAvatarRollsPromptOnlyMigration } from './rekey-avatar-rolls-prompt-only-v1';

/**
 * All available migrations.
 * Order here doesn't matter - migrations will be sorted by dependencies.
 *
 * Only includes migrations from v2.7.0 and later.
 */
export const migrations: Migration[] = [
  // Web search decoupling
  addUseNativeWebSearchFieldMigration,
  // Mount points migration
  createMountPointsMigration,
  // Fix missing storage keys
  fixMissingStorageKeysMigration,
  // Fix orphan PERSONA participants
  fixOrphanPersonaParticipantsMigration,
  // Cleanup orphan file records
  cleanupOrphanFileRecordsMigration,
  // LLM logs collection
  addLLMLogsCollectionMigration,
  // SQLite initial schema (only runs on SQLite backend)
  sqliteInitialSchemaMigration,
  // Centralized data directory migration
  migrateToCentralizedDataDirMigration,
  // Per-project mount points
  perProjectMountPointsMigration,
  // Folder entities migration
  createFolderEntitiesMigration,
  // Remove auth tables (single-user mode)
  removeAuthTablesMigration,
  // Re-encrypt API keys after single-user migration
  reencryptApiKeysMigration,
  // Add defaultImageProfileId to characters
  addDefaultImageProfileFieldMigration,
  // Migrate user plugins to site plugins (single-user mode)
  migrateUserPluginsToSiteMigration,
  // Migrate site plugins to data directory
  migrateSitePluginsToDataDirMigration,
  // Drop sync tables (sync functionality removed)
  dropSyncTablesMigration,
  // Add tool settings fields to chats
  addChatToolSettingsFieldsMigration,
  // Add default tool settings fields to projects
  addProjectToolSettingsFieldsMigration,
  // Create embedding tables for built-in TF-IDF provider
  createEmbeddingTablesMigration,
  // Add state fields to chats and projects
  addStateFieldsMigration,
  // Add autoDetectRng field to chat_settings
  addAutoDetectRngFieldMigration,
  // Add compressionCache field to chats
  addCompressionCacheFieldMigration,
  // Add agent mode fields
  addAgentModeFieldsMigration,
  // Add story backgrounds fields
  addStoryBackgroundsFieldsMigration,
  // Add imageProfileId field to chats (per-chat instead of per-participant)
  addChatImageProfileFieldMigration,
  // Add dangerous content handling fields
  addDangerousContentFieldsMigration,
  // Add chat-level danger classification fields
  addChatDangerClassificationFieldsMigration,
  // Fix chat updatedAt timestamps polluted by background jobs
  fixChatUpdatedAtTimestampsMigration,
  // Add aliases field to characters
  addCharacterAliasesFieldMigration,
  // Add pronouns field to characters
  addCharacterPronounsFieldMigration,
  // Add clothingRecords field to characters
  addCharacterClothingRecordsFieldMigration,
  // Fix chat messageCount to only count visible message bubbles
  fixChatMessageCountsMigration,
  // Add memory gate fields (reinforcement tracking, related links)
  addMemoryGateFieldsMigration,
  // Migrate legacy JSONL file entries to SQLite
  migrateLegacyJsonlFilesMigration,
  // Add missing columns to chat_messages and fix empty JSON strings
  addChatMessageMissingColumnsMigration,
  // Normalize vector embedding storage to Float32 BLOBs
  normalizeVectorStorageMigration,
  // Add allowToolUse field to connection profiles
  addProfileAllowToolUseFieldMigration,
  // Drop mount points system (S3 + mount point abstraction removed)
  dropMountPointsMigration,
  // Move LLM logs to separate database
  moveLLMLogsToSeparateDbMigration,
  // Add fileStatus field to files table
  addFileStatusFieldMigration,
  // Restructure file storage from old users/{userId}/... layout to new flat layout
  restructureFileStorageMigration,
  // Cleanup pass for file storage restructure (category dirs, thumbnails, .DS_Store)
  restructureFileStorageCleanupMigration,
  // Fix TEXT embeddings written back by update path (should be Float32 BLOBs)
  fixTextEmbeddingsAfterUpdateMigration,
  // Add sortIndex field to connection profiles for custom ordering
  addConnectionProfileSortIndexMigration,
  // Drop encryption columns from api_keys (ciphertext → key_value, drop iv/authTag)
  dropApiKeyEncryptionColumnsMigration,
  // Decrypt API key values left as ciphertext after column rename
  decryptApiKeyValuesMigration,
  // Drop pepper_vault table (encryption simplified)
  dropPepperVaultMigration,
  // Add whisper target field to chat_messages
  addWhisperTargetFieldMigration,
  // Add turn queue field to chats for server-side turn management
  addTurnQueueFieldMigration,
  // Add scene state tracking field to chats
  addSceneStateFieldMigration,
  // Add help tools field to characters
  addHelpToolsFieldMigration,
  // Add auto-lock settings field to chat_settings
  addAutoLockSettingsFieldMigration,
  // Add chatType field to chats for help chat support
  addChatTypeFieldMigration,
  // Create instance_settings table for instance-level configuration
  createInstanceSettingsTableMigration,
  // Migrate participant isActive boolean to status enum
  migrateParticipantStatusFieldMigration,
  // Add isSilentMessage field to chat_messages
  addSilentMessageFieldMigration,
  // Convert character scenario string to scenarios array
  convertScenarioToScenariosMigration,
  // Add defaultTimestampConfig field to characters
  addCharacterTimestampConfigFieldMigration,
  // Add defaultScenarioId and defaultSystemPromptId fields to characters
  addCharacterDefaultIdsFieldsMigration,
  // Add scenarioText field to chats for persisting selected scenario content
  addChatScenarioTextFieldMigration,
  // Add modelClass field to connection profiles for capability tier classification
  addConnectionProfileModelClassFieldMigration,
  // Add maxTokens field to connection profiles for budget-driven compression
  addConnectionProfileMaxTokensFieldMigration,
  // Fix memory timestamps to match source message timestamps
  fixMemoryTimestampsFromSourceMigration,
  // Create wardrobe_items table for modular wardrobe system
  createWardrobeItemsTableMigration,
  // Add equippedOutfit field to chats for per-character outfit tracking
  addEquippedOutfitFieldMigration,
  // Add canDressThemselves and canCreateOutfits flags to characters
  addCharacterWardrobeFlagsMigration,
  // Migrate existing clothing records to wardrobe_items table
  migrateClothingRecordsToWardrobeMigration,
  // Add pendingOutfitNotifications field to chats
  addPendingOutfitNotificationsFieldMigration,
  // Add characterAvatars and avatarGenerationEnabled fields to chats
  addCharacterAvatarsFieldsMigration,
  // Add defaultAvatarGenerationEnabled field to projects
  addProjectAvatarGenerationDefaultMigration,
  // Create outfit_presets table and add archivedAt to wardrobe_items
  createOutfitPresetsAndArchiveMigration,
  // Convert all non-WebP, non-SVG images to WebP format
  convertImagesToWebPMigration,
  // Rename persona DB columns
  renamePersonaColumnsMigration,
  // Add narrationDelimiters field to roleplay_templates
  addNarrationDelimitersFieldMigration,
  // Migrate plugin roleplay templates to native built-in, rename annotationButtons to delimiters
  migratePluginTemplatesToNativeMigration,
  // Add defaultImageProfileId to projects for project-level image profile default
  addProjectDefaultImageProfileMigration,
  // Create character_plugin_data table for per-character per-plugin metadata
  createCharacterPluginDataTableMigration,
  // Add renderedMarkdown field to chats for Scriptorium conversation rendering
  addRenderedMarkdownFieldMigration,
  // Create conversation tables for Scriptorium (annotations + chunks)
  createConversationTablesMigration,
  // Create help_docs table for runtime-embedded help documentation
  createHelpDocsTableMigration,
  // Add document mode fields for Scriptorium Phase 3.5
  addDocumentModeFieldsMigration,
  // Add characterDocumentMountPointId field to characters
  addCharacterDocumentMountPointFieldMigration,
  // Add readPropertiesFromDocumentStore field to characters
  addReadPropertiesFromDocumentStoreFieldMigration,
  // Normalise all stored embeddings to unit length for fast cosine similarity
  normalizeEmbeddingsUnitVectorsMigration,
  // Add autoHousekeepingSettings column to chat_settings
  addAutoHousekeepingSettingsFieldMigration,
  // Add memoryExtractionLimits column to chat_settings
  addMemoryExtractionLimitsFieldMigration,
  // Add memoryExtractionConcurrency column to chat_settings
  addMemoryExtractionConcurrencyFieldMigration,
  // Move memory extraction knobs out of chat_settings into instance_settings
  migrateExtractionKnobsToInstanceSettingsMigration,
  // Add supportsImageUpload column to connection_profiles
  addProfileSupportsImageUploadFieldMigration,
  // Add Lantern image alert columns to projects and chats
  addLanternImageAlertFieldsMigration,
  // Convert project file storage into per-project Scriptorium document stores
  convertProjectFilesToDocumentStoresMigration,
  // Add systemSender column to chat_messages
  addSystemSenderFieldMigration,
  // Add allowCrossCharacterVaultReads column to chats
  addChatCrossCharacterVaultReadsFieldMigration,
  // Drop file_permissions table (LLM write approval flow retired)
  dropFilePermissionsMigration,
  // Add systemTransparency column to characters
  addCharacterSystemTransparencyFieldMigration,
  // Add officialMountPointId column to projects + backfill from `Project Files: <name>` stores
  addProjectOfficialMountPointMigration,
  // Add compositionModeDefault column to chat_settings
  addCompositionModeDefaultFieldMigration,
  // Add compiledIdentityStacks column to chats (Phase H system-prompt precompile)
  addCompiledIdentityStacksFieldMigration,
  // Add hostEvent column to chat_messages (per-character Librarian summaries)
  addHostEventFieldMigration,
  // Add systemKind column to chat_messages (Salon collapsed-bar labels)
  addSystemKindFieldMigration,
  // Backfill memories.aboutCharacterId via name-presence heuristic
  alignAboutCharacterIdMigration,
  // v2: re-run with the holder-dominance tiebreaker
  alignAboutCharacterIdV2Migration,
  // Add identity field to characters table
  addCharacterIdentityFieldMigration,
  // Add manifesto field to characters table
  addCharacterManifestoFieldMigration,
  // Add archive-tombstone fields to characters table
  addCharacterArchiveFieldsMigration,
  // Re-absorb leftover project files into database-backed official store
  reabsorbLeftoverProjectFilesMigration,
  // Relink legacy files.storageKey rows to mount-blob shims (Stage-1 follow-up)
  relinkFilesToMountBlobsMigration,
  // Add requestHashes column to llm_logs (cache-stability instrumentation)
  addLLMLogsRequestHashesColumnMigration,
  // Add rawProviderUsage column to llm_logs (Layer-1 raw-usage snapshot)
  addLLMLogsRawProviderUsageColumnMigration,
  // Add autonomousRunId column to llm_logs (per-run budget accounting)
  addLLMLogsAutonomousRunIdColumnMigration,
  // Add summarization-gate tracking columns to chats (triple-gate Phase 2)
  addSummarizationGateFieldsMigration,
  // Add summaryAnchor column to chat_messages (whisper anchoring Phase 3c)
  addSummaryAnchorFieldMigration,
  // Add summaryAnchorMessageIds column to chats (edit-aware invalidation Phase 4)
  addSummaryAnchorMessageIdsFieldMigration,
  // Add Matryoshka truncation columns to embedding_profiles
  addEmbeddingProfileTruncationFieldsMigration,
  // Apply Matryoshka truncation to existing stored vectors
  applyEmbeddingProfileTruncationMigration,
  // Terminal sessions table for in-chat terminal feature
  addTerminalSessionsTableMigration,
  // Terminal Mode fields on chats (split-pane persistence)
  addTerminalModeFieldsMigration,
  // Add componentItemIds column to wardrobe_items (composite items)
  addWardrobeComponentItemIdsMigration,
  // Migrate outfit_presets rows into composite wardrobe_items
  migrateOutfitPresetsToCompositesMigration,
  // Convert chats.equippedOutfit slot values from UUID|null to UUID[]
  convertEquippedOutfitToArraysMigration,
  // Drop the outfit_presets table (after backup snapshot)
  dropOutfitPresetsTableMigration,
  // Drop the wardrobe_items table (after backup snapshot; gated on vault population)
  dropWardrobeItemsTableMigration,
  // Provision the global Lantern Backgrounds mount point
  provisionLanternBackgroundsMountMigration,
  // Move _general/story-backgrounds/ and root _general/generated_*.webp into Lantern Backgrounds mount
  migrateGeneralStoryBackgroundsToMountMigration,
  // Move character avatars off _general/ into each character's vault under images/
  migrateCharacterAvatarsToVaultsMigration,
  // Provision the global Quilltap Uploads mount point
  provisionUserUploadsMountMigration,
  // Sweep any remaining files under _general/ into the Quilltap Uploads mount
  migrateRemainingGeneralToUploadsMigration,
  // Provision the global Quilltap General mount point (houses general Scenarios/)
  provisionGeneralMountMigration,
  // Add customAnnouncer column to chat_messages (Insert Announcement composer button)
  addCustomAnnouncerFieldMigration,
  // Add transport column to connection_profiles + pendingExternalPrompt/Attachments to chat_messages (The Courier)
  addCourierTransportFieldsMigration,
  // Add Courier delta-mode column to connection_profiles + courierCheckpoints to chats + pendingExternalPromptFull to chat_messages
  addCourierDeltaFieldsMigration,
  // Add commonplaceSceneCache column to chats for per-target scene-state diffing
  addCommonplaceSceneCacheMigration,
  // Split doc_mount_files into content + link rows; rekey chunks to linkId
  addDocMountFileLinksMigration,
  // Add uncensoredImageDescriptionProfileId column to chat_settings (Phase 2 photos)
  addUncensoredImageDescriptionProfileFieldMigration,
  // Photo gallery Phase 3: mirror CHARACTER-tagged images into vault photos/ + atomic cutover
  migrateCharacterPhotosToVaultMigration,
  // Add opaqueContent column to chat_messages (per-chat opaque-anywhere Staff voicing)
  addOpaqueContentFieldMigration,
  // Repair drifted folderId on doc_mount_file_links rows
  repairDocMountFileLinkFolderIdsMigration,
  // Add reinforcedImportance index on memories (CLI default sort)
  addMemoriesReinforcedImportanceIndexMigration,
  // Scrub dangling relatedMemoryIds left by historical deletion paths
  repairDanglingRelatedMemoryEdgesV1Migration,
  // Add pseudoToolMode column to connection_profiles
  addPseudoToolModeFieldMigration,
  // Reconcile files.mimeType/size with the mount blob (post-transcode metadata was dropped on the floor)
  repairFilesMimeAndSizeFromMountBlobMigration,
  // Recompute doc_mount_blobs.sha256 from stored bytes; correct paired doc_mount_files.sha256
  repairMountBlobSha256FromBytesMigration,
  // Per-chat Concierge override (Safe/Flagged/Off-duty tri-state)
  addChatConciergeOverrideMigration,
  // Widen conciergeOverride to admit 'UNCENSORED' (four-state Concierge control)
  widenConciergeOverrideDomainMigration,
  // Add composerSpellcheck column to chat_settings (Composer spellcheck toggle)
  addComposerSpellcheckFieldMigration,
  // Add text_replacement_rules table (Layer 1.5 composer text-replacement rules)
  addTextReplacementRulesTableMigration,
  // Add textReplacementsEnabled column to chat_settings (Layer 1.5 master toggle)
  addTextReplacementsEnabledFieldMigration,
  // 4.6 character vault cutover: settle every character into its vault and drop the legacy content columns
  cutoverCharactersToVaultMigration,
  // 4.6 private character rooms: schema substrate for autonomous-room runs and scheduling
  addAutonomousRoomsFieldsMigration,
  // 4.6 turn rotation: persist spokenThisCycle so user characters can join the rotation
  addSpokenThisCycleFieldMigration,
  // Aurora Core whisper: per-chat + per-character override columns
  addCoreWhisperFieldsMigration,
  // Aurora Core whisper: global-default column on chat_settings
  addCoreWhisperSettingsFieldMigration,
  // 4.6 private character rooms: runPausedAt for resume-excludes-paused-time wall-clock accounting
  addAutonomousRunPausedAtMigration,
  // 4.6 private character rooms: runPausedAccumMs so wall-clock excludes paused time without shifting runStartedAt
  addAutonomousRunPausedAccumMigration,
  // Drop the dead singular scenario column from characters (legacy of the scenarios[] array)
  dropCharacterScenarioColumnMigration,
  // Thinking display: reasoningContent + reasoningSegments columns on chat_messages
  addChatMessageReasoningColumnsMigration,
  // Thinking display: showThinking (chats) + thinkingDisplay (chat_settings) columns
  addThinkingDisplayFieldsMigration,
  // Salon auto-scroll: autoScrollOnResponseComplete column on chat_settings
  addAutoScrollOnResponseCompleteFieldMigration,
  // 4.6 private character rooms: budgetExcludeCacheHits column on chats (optional all-tokens budget mode)
  addAutonomousBudgetCacheModeMigration,
  // 4.6 private character rooms: runMilestonesAnnounced column on chats (per-run pacing-nudge bitmask)
  addAutonomousRunMilestonesMigration,
  // Answer confirmation: confirmed/notes/revised/original columns on chat_messages + answerConfirmationOverride on chats
  addAnswerConfirmationColumnsMigration,
  // Carina (inline LLM queries): canBeCarina answerer flag on characters
  addCarinaFlagMigration,
  // Carina (inline LLM queries): carinaMeta provenance column on chat_messages
  addCarinaMessageMetaMigration,
  // 4.7 project store cutover: fold each project into its official document store and drop the legacy columns (incl. userId)
  cutoverProjectsToStoreMigration,
  // Groups: slim groups table (main DB)
  createGroupsTableMigration,
  // Groups: join tables — group_doc_mount_links + group_character_members (mount-index DB)
  createGroupJoinTablesMigration,
  // RP formatting overhaul: add kind discriminant (wrap/linePrefix) to template delimiters
  rpDelimiterKindsMigration,
  // Brahma Console: consoleConnectionProfileId column on chats (per-chat model selection)
  addConsoleConnectionProfileFieldMigration,
  // Unique connection-profile names: de-dup + unique index on (userId, lower(trim(name)))
  addConnectionProfileUniqueNameIndexMigration,
  // Scriptorium per-document policy flags on doc_mount_file_links + frontmatter backfill
  addDocMountFilePolicyFlagsMigration,
  // Commonplace recall anti-repetition: commonplaceRecallHistory ring-buffer column on chats
  addCommonplaceRecallHistoryMigration,
  // "Nothing to add" turn-skipping: turnSkippingEnabled toggle column on chats
  addTurnSkippingFieldMigration,
  // DB size reduction: re-pack stored embeddings as int8 (self-describing quantized format)
  quantizeEmbeddingsMigration,
  // Pascal the Croupier (custom pseudo-tools): pascalMeta roll-record column on chat_messages
  addPascalMessageMetaMigration,
  // Pascal's custom pseudo-tools: customTools toggle column on chat_settings
  addCustomToolsFieldMigration,
  // Episodic recall overhaul: occurredAt/narrativeTime/entities/kind on memories + chats.timelineMode
  addEpisodicMemoryFieldsMigration,
  // Story clock: backfill timestampConfig.fictionalBaseRealTime so fictional clocks advance
  anchorFictionalClockBaseMigration,
  // Scriptorium hard links: linkGroupId column on doc_mount_file_links + orphaned-content sweep
  addDocMountLinkGroupsMigration,
  // The Almanack: connectionProfileId + imageProfileId attribution columns on llm_logs
  addLLMLogsProfileColumnsMigration,
  // Layer 2.0e composer emoji: composerEmoji toggle column on chat_settings
  addComposerEmojiFieldMigration,
  // Layer 2.0u composer Unicode: composerUnicode toggle column on chat_settings
  addComposerUnicodeFieldMigration,
  // Layer 1.6 smart typography: smartTypographySettings JSON column on chat_settings
  addSmartTypographySettingsFieldMigration,
  // Section-level help search: help_doc_chunks table
  createHelpDocChunksTableMigration,
  // Per-profile multi-character [Name] turn anchor (replaces the Anthropic-only carve-out)
  addProfileMultiCharacterPrefillFieldMigration,
  // Turn that anchor off on profiles that run a thinking turn (bugs 68, 85)
  retirePrefillOnThinkingProfilesMigration,
  // Provider fallback chains: every profile can name an understudy
  addProfileFallbackFieldsMigration,
  // Chat activity: recompute lastMessageAt from character-authored messages only (bug 112)
  recomputeChatLastMessageAtMigration,
  // File tree: collapse duplicate folder rows + unique (userId, projectId, path) index (bug 114)
  collapseDuplicateFoldersMigration,
  // Realign files.sha256 with the stored bytes so FileEntries join to their mount blobs (bug 117)
  realignFileEntrySha256Migration,
  // Message route trail: routeTrail column on chat_messages (every model tried, in order)
  addRouteTrailMessageColumnMigration,
  // Fixed rotation: cycleOrderParticipantIds column on chats (the cycle's drawn speaking order)
  addCycleOrderColumnMigration,
  // Generated images: clear the "Story background for: …" / "— wardrobe portrait" labels stored as descriptions (bug 132)
  clearGeneratedImagePlaceholderDescriptionsMigration,
  // Impersonated lines in the character's own voice: impersonationVoiceRewrite toggle column on chat_settings
  addImpersonationVoiceRewriteFieldMigration,
  // Salon transcript as a subscribed read: transcriptVersion counter column on chats
  addTranscriptVersionColumnMigration,
  // Avatar configuration cache: generationKey column + index on files
  addFileGenerationKeyColumnMigration,
  // Avatar configuration cache: one image per character per configuration
  collapseDuplicateAvatarRollsMigration,
  // Salon Inform: chat_informs table (out-of-character passages handed to LLM seats)
  addChatInformsTableMigration,
  // Conversation summaries: clear the ones that are really the chat's own scenario (bug 158)
  clearScenarioSeededChatSummariesMigration,
  // Scriptorium images: re-encode untranscoded bitmaps and oversized lossless WebP
  recompressOversizedMountBlobsMigration,
  // LLM logs: store the prompt/response payloads brotli-compressed
  compressLlmLogPayloadsMigration,
  // Scriptorium transcripts: store the rendered chunk text brotli-compressed
  compressConversationChunkContentMigration,
  // Message search: the FTS5 index that replaces the LIKE scan (and unblocks
  // compressing chat_messages.content — must come before it)
  createChatMessageFtsMigration,
  // Transcripts: store the four large chat_messages text columns compressed
  compressChatMessageTextMigration,
  // Concierge refusal ledger: moderationRefusalCount / lastModerationRefusalAt on chats
  addChatRefusalLedgerMigration,
  // Concierge three states: conciergeMode / conciergeModeSetBy / conciergeModeReason on chats
  addChatConciergeModeMigration,
  // Concierge settings: chat_settings.conciergeSettings, backfilled from the retired mode
  addConciergeSettingsMigration,
  // Concierge: drop the legacy chats.conciergeOverride column
  dropChatConciergeOverrideMigration,
  // Scriptorium: drop chats.renderedMarkdown (rendered on demand now)
  dropChatRenderedMarkdownMigration,
  // Salon Inform: chat_informs.permanent (standing informs, delivered every turn)
  addChatInformsPermanentMigration,
  // Impersonated lines: impersonationVoiceRewrite (on/off) → impersonationVoiceMode (off / ask / always)
  impersonationVoiceModeMigration,
  // Wardrobe wear ledger: the table, then a one-time seed from current outfits
  addWardrobeWearStatsTableMigration,
  seedWardrobeWearStatsMigration,
  // Wardrobe item images: chat_settings.wardrobeImageSettings
  addWardrobeImageSettingsFieldMigration,
  // Memory consolidation and tiers: hot/cold tier + digest bookkeeping
  addMemoryTiersMigration,
  // Memory: supersededAt, the cold-retention clock (bug 225)
  addMemorySupersededAtMigration,
  // Scenarios from anywhere: chats.scenarioSource / scenarioNotes
  addChatScenarioSourceMigration,
  // Memory: chats.episodeExtractionWatermarkMessageId (bug 207)
  addEpisodeExtractionWatermarkMigration,
  // Memory: recompute reinforcedImportance (count 1 equals importance, bug 216)
  recomputeReinforcedImportanceMigration,
  // Memory: re-stamp legacy UTC-midnight occurredAt at local midnight (PR 90 review)
  rezoneLegacyMemoryOccurredAtMigration,
  repairMemoryOccurredAtFromSourceMigration,
  // Memory: partial supersededById index (delete chokepoint digest scrub)
  addMemoriesSupersededByIndexMigration,
  // Memory: housekeeping settings → instance_settings.memoryMaintenance; dead memory knobs dropped
  moveMemoryMaintenanceSettingsMigration,
  // Memory: memories.embedding is the only copy; vector_entries / vector_indices dropped (Phase B)
  retireMemoryVectorEntriesMigration,
  // Memory: memory_extraction_cursors; chats watermark columns dropped (Phase D)
  addMemoryExtractionCursorsMigration,
  // Memory: the retired INTER_CHARACTER_MEMORY job rows (Phase D)
  dropInterCharacterMemoryJobsMigration,
  // Built-in TF-IDF: tfidf_vocabularies.textShapeVersion (anchor-free text shape)
  addTfidfTextShapeVersionMigration,
  // Memory: the retired MEMORY_HOUSEKEEPING / MEMORY_CONSOLIDATION job rows (Phase F)
  dropHousekeepingConsolidationJobsMigration,
  // Pascal trigger phrases: customToolTriggers toggle column on chat_settings
  addCustomToolTriggersFieldMigration,
  // Pascal operator intervention: customToolIntervention toggle column on chat_settings
  addCustomToolInterventionFieldMigration,
  // Composer slash commands: composerSlashCommands toggle column on chat_settings
  addComposerSlashCommandsFieldMigration,
  // Composer document references: composerDocReferences toggle column on chat_settings
  addComposerDocReferencesFieldMigration,
  // Wardrobe outfit history: the table, then a one-time seed of entry 0 from current outfits
  addChatWardrobeHistoryTableMigration,
  // Wardrobe outfit history: actorToolName (the custom tool behind a Pascal change)
  addChatWardrobeHistoryToolNameMigration,
  seedChatWardrobeHistoryMigration,
  // Inventory: chats.equippedInventory (the objects each character carries)
  addChatEquippedInventoryMigration,
  // Inventory tools: characters.canManageInventory (gates the inventory_* tools)
  addCharacterInventoryFlagMigration,
  // Ariel: terminal_sessions.cols/rows (geometry for replaying a transcript, bug 255)
  addTerminalSessionGeometryMigration,
  // Memory: memories.keystone (operator-marked standing facts, inner-circle recall Part C)
  addMemoryKeystoneMigration,
  // Storyteller mode: chats.turnMode, chat_messages.storytellerBid, storyteller_rounds
  addStorytellerModeMigration,
  // Storyteller mode: llm_logs.storytellerRoundId (groups a round in the inspector)
  addLLMLogsStorytellerRoundIdColumnMigration,
  // Novel template: roleplay_templates.unmarkedStyle / markdownAsterisks
  addRoleplayTemplateUnmarkedFieldsMigration,
  // Anthropic API 2026-10-21: drop temperature/top_p/top_k from Anthropic profiles
  stripAnthropicSamplingParametersMigration,
  // Global search: drop Staff messages and announcement bubbles from the message index (#121)
  reindexChatMessageFtsCharacterOnlyMigration,
  // Deus Ex Machina: chat_messages.isEstablishedFact (operator lines posted as established fact)
  addEstablishedFactFieldMigration,
  // Vision input cap: connection_profiles.maxImagesPerRequest (most images sent in one request)
  addProfileMaxImagesPerRequestMigration,
  // Tool-result elision window: connection_profiles.toolResultVerbatimTurns (turns a result stays in full)
  addProfileToolResultVerbatimTurnsMigration,
  // Salon avatar timeline: chat_avatar_timeline (each bubble keeps the look it was written in)
  addChatAvatarTimelineTableMigration,
  // The opening: chats.openingState / openingPhase (a chat is cast, then opened)
  addChatOpeningStateMigration,
  // Built-in roleplay templates: fixed (UUIDv5) ids, every pointer re-keyed (#190)
  rekeyBuiltInRoleplayTemplatesMigration,
  // Background jobs: completedAt on DEAD rows, so the reaper can retire them (#194)
  backfillDeadJobCompletedAtMigration,
  // Memory: one-way links left by the pre-4.13 consolidation writes made two-way (A9)
  symmetrizeMemoryLinksMigration,
  // Brahma Console Writing Assistant: chats.consoleMode / consoleContext
  addConsoleWritingAssistantFieldsMigration,
  // Files: mimeType / size realigned after the 4.10 blob re-encode left them stale
  repairFilesMimeAndSizeFromMountBlobV2Migration,
  // Calliope: chats.themeDraftId (a theme conversation belongs to one draft)
  addCalliopeThemeDraftFieldMigration,
  // Files: generationModeration (moderated / uncensored-profile / -routed / -failover)
  addFileGenerationModerationColumnMigration,
  // Dynamic backgrounds: chat_settings.dynamicBackgrounds
  addDynamicBackgroundsSettingsFieldMigration,
  // Files: sha256 realigned again for generated images that took the provider's raw-bytes hash
  realignFileEntrySha256V2Migration,
  // Connection profiles: the [Name] prefill off where a gateway serves Claude
  retirePrefillOnGatewayClaudeProfilesMigration,
  // Commonplace Book: characters.canEditMemories (gates read_memory and edit_memory)
  addCharacterMemoryEditFlagMigration,
  // Usage: connection profiles' chat / automatic ledgers; chats' cache-token totals
  splitProfileUsageCountersMigration,
  // Chat settings: drop the unused sidebarWidth column
  dropChatSettingsSidebarWidthMigration,
  // Autonomous rooms: chats.runSpendUSD (the run's estimated spend, for the spend cap)
  addAutonomousRunSpendMigration,
  // Chat settings: the timezone column the instance default time zone never had
  addChatSettingsTimezoneMigration,
  // Provider models: duplicates collapsed, then a unique index on the model key (#414)
  collapseDuplicateProviderModelsMigration,
  // Chat documents: duplicates collapsed, then the store compared through COALESCE (#414)
  collapseDuplicateChatDocumentsMigration,
  // Files: the document-store link a mount-blob row's write created (#401)
  addFilesMountLinkIdMigration,
  // Document stores: the loose _general/ files moved into the Quilltap General store (#402)
  moveGeneralDocFilesToStoreMigration,
  // Disguises: chat_disguise_timeline (the ledger of who wore which face, when)
  addChatDisguiseTimelineTableMigration,
  // Disguises: held_mail (letters waiting for a disguise nobody is wearing)
  addHeldMailTableMigration,
  // Disguises: a characterId index on chat_disguise_timeline
  addChatDisguiseTimelineCharacterIndexMigration,
  // Avatar configuration cache: re-key every roll on its prompt alone
  rekeyAvatarRollsPromptOnlyMigration,
  addChatWebSearchProviderMigration,
  // Connection profiles: clear the [Name] prefill the old on-by-default rule stored (#455)
  resetDefaultMultiCharacterPrefillMigration,
  // Profiles: one default per kind, the one already in use (#512)
  repairDuplicateDefaultProfilesMigration,
  // Chat messages: delete the unread context-summary rows
  deleteContextSummaryRowsMigration,
  // Characters, chats, users: drop the dead columns
  dropCharacterDefaultRoleplayTemplateMigration,
  dropChatShowSystemEventsOverrideMigration,
  dropUsersAuthColumnsMigration,
  // Instance settings: the chat_settings row becomes instance_settings keys
  foldChatSettingsIntoInstanceSettingsMigration,
  // Owner rows: rows saved under a retired user id go to the single user
  rehomeRetiredUserRowsMigration,
  // Image and embedding profiles: later duplicate names renamed, then a unique name index on each
  addProfileUniqueNameIndexesMigration,
  // Files: the legacy folders table goes
  dropLegacyFoldersTableMigration,
  // Files: stored references re-addressed to link ids, with aliases for the retired ids
  retargetFileReferencesToLinksMigration,
  // Background jobs: avatar refreshes held for the next turn get the HELD status (#598)
  convertHeldAvatarJobsToHeldStatusMigration,
  // Instance settings: the frozen chat_settings table goes
  dropChatSettingsTableMigration,
  // Files: each row's metadata copied beside its link (link meta and subjects)
  copyFileMetadataBesideLinksMigration,
  // Files: each row's caption, project and re-filed folder onto its link; archive sidecars
  moveFileRowFactsOntoLinksMigration,
  // Files: the retired files table goes, once every row is accounted for
  dropFilesTableMigration,
  // The running history and scene closes: histories, sweep cursors, filings, the close ledger
  addHistoryAndSceneCloseTablesMigration,
  // Scriptorium: chunks holding a whisper re-embedded from the room's view (#698)
  reembedWhisperConversationChunksMigration,
  // Wardrobe: the cleartext snapshot the outfit-presets table drop left on disk is removed (#752)
  removeOutfitPresetsSnapshotMigration,
  // Wardrobe: the cleartext snapshot the wardrobe-items table drop left is removed, unless it may be the only copy
  removeWardrobeItemsSnapshotMigration,
  // Wardrobe: an empty wardrobe_items table re-created after its drop goes again (#766)
  dropResurrectedWardrobeItemsTableMigration,
  // Upgraded instances: columns that came back after their drop go again (#767)
  dropResurrectedColumnsMigration,
  // Upgraded instances: the group join tables get the NOT NULL id a new instance has (#767)
  rebuildGroupJoinTablesNotNullIdMigration,
  // Upgraded instances: tables, indexes and leftovers brought to a new instance's statements
  normalizeUpgradedSchemaMigration,
  // Scriptorium: standalone .svg blobs in database stores become documents (#768)
  convertSvgBlobsToDocumentsMigration,
  // Connection profiles: capability and modelClassSource; derived classes re-derived (#776)
  addProfileCapabilityFieldsMigration,
  // The Courier: chat_messages.pendingExternalDelivery, the informs and mail alerts a parked turn owes (#870)
  addCourierPendingDeliveryFieldMigration,
  // wardrobe_wear_stats: the createdAt index an upgraded instance could lack (#987)
  addWardrobeWearStatsCreatedAtIndexMigration,
  // Scriptorium: links and folders whose folder row was deleted from under them are filed again by path (#1110)
  repairDocMountMissingFolderRefsMigration,
  // Scriptorium: annotations record the seat that wrote them, and are keyed by it (#1017)
  addAnnotationParticipantIdMigration,
  // Scriptorium: Markdown files kept in the database are closed to characters as their frontmatter asks
  closeHeldMarkdownByFrontmatterMigration,
  // Scriptorium: text files that are not Markdown are closed where their own frontmatter says so
  closeOtherTextByFrontmatterMigration,
  // Main database: the createdAt indexes that only a used table had
  addCreatedAtIndexesMigration,
  // Main database: chats imported before 5.1 are dated by their own lines (seats, lastMessageAt)
  dateImportedChatSeatsMigration,
  // chat_messages.drewOnClosedFile (lines written after a file closed to embedding was read)
  addDrewOnClosedFileFieldMigration,
];

export {
  // Web search decoupling
  addUseNativeWebSearchFieldMigration,
  // Mount points migration
  createMountPointsMigration,
  // Fix missing storage keys
  fixMissingStorageKeysMigration,
  // Fix orphan PERSONA participants
  fixOrphanPersonaParticipantsMigration,
  // Cleanup orphan file records
  cleanupOrphanFileRecordsMigration,
  // LLM logs collection
  addLLMLogsCollectionMigration,
  // SQLite initial schema
  sqliteInitialSchemaMigration,
  // Centralized data directory migration
  migrateToCentralizedDataDirMigration,
  // Per-project mount points
  perProjectMountPointsMigration,
  // Folder entities migration
  createFolderEntitiesMigration,
  // Remove auth tables (single-user mode)
  removeAuthTablesMigration,
  // Re-encrypt API keys after single-user migration
  reencryptApiKeysMigration,
  // Add defaultImageProfileId to characters
  addDefaultImageProfileFieldMigration,
  // Migrate user plugins to site plugins (single-user mode)
  migrateUserPluginsToSiteMigration,
  // Migrate site plugins to data directory
  migrateSitePluginsToDataDirMigration,
  // Drop sync tables (sync functionality removed)
  dropSyncTablesMigration,
  // Add tool settings fields to chats
  addChatToolSettingsFieldsMigration,
  // Add default tool settings fields to projects
  addProjectToolSettingsFieldsMigration,
  // Create embedding tables for built-in TF-IDF provider
  createEmbeddingTablesMigration,
  // Add state fields to chats and projects
  addStateFieldsMigration,
  // Add autoDetectRng field to chat_settings
  addAutoDetectRngFieldMigration,
  // Add compressionCache field to chats
  addCompressionCacheFieldMigration,
  // Add agent mode fields
  addAgentModeFieldsMigration,
  // Add story backgrounds fields
  addStoryBackgroundsFieldsMigration,
  // Add imageProfileId field to chats (per-chat instead of per-participant)
  addChatImageProfileFieldMigration,
  // Add dangerous content handling fields
  addDangerousContentFieldsMigration,
  // Add chat-level danger classification fields
  addChatDangerClassificationFieldsMigration,
  // Fix chat updatedAt timestamps polluted by background jobs
  fixChatUpdatedAtTimestampsMigration,
  // Add aliases field to characters
  addCharacterAliasesFieldMigration,
  // Add pronouns field to characters
  addCharacterPronounsFieldMigration,
  // Add clothingRecords field to characters
  addCharacterClothingRecordsFieldMigration,
  // Fix chat messageCount to only count visible message bubbles
  fixChatMessageCountsMigration,
  // Add memory gate fields (reinforcement tracking, related links)
  addMemoryGateFieldsMigration,
  // Migrate legacy JSONL file entries to SQLite
  migrateLegacyJsonlFilesMigration,
  // Add missing columns to chat_messages and fix empty JSON strings
  addChatMessageMissingColumnsMigration,
  // Normalize vector embedding storage to Float32 BLOBs
  normalizeVectorStorageMigration,
  // Add allowToolUse field to connection profiles
  addProfileAllowToolUseFieldMigration,
  // Drop mount points system (S3 + mount point abstraction removed)
  dropMountPointsMigration,
  // Move LLM logs to separate database
  moveLLMLogsToSeparateDbMigration,
  // Add fileStatus field to files table
  addFileStatusFieldMigration,
  // Restructure file storage from old users/{userId}/... layout to new flat layout
  restructureFileStorageMigration,
  // Cleanup pass for file storage restructure
  restructureFileStorageCleanupMigration,
  // Fix TEXT embeddings written back by update path
  fixTextEmbeddingsAfterUpdateMigration,
  // Add sortIndex field to connection profiles for custom ordering
  addConnectionProfileSortIndexMigration,
  // Drop encryption columns from api_keys (ciphertext → key_value, drop iv/authTag)
  dropApiKeyEncryptionColumnsMigration,
  // Decrypt API key values left as ciphertext after column rename
  decryptApiKeyValuesMigration,
  // Drop pepper_vault table (encryption simplified)
  dropPepperVaultMigration,
  // Add whisper target field to chat_messages
  addWhisperTargetFieldMigration,
  // Add turn queue field to chats for server-side turn management
  addTurnQueueFieldMigration,
  // Add scene state tracking field to chats
  addSceneStateFieldMigration,
  // Add help tools field to characters
  addHelpToolsFieldMigration,
  // Add auto-lock settings field to chat_settings
  addAutoLockSettingsFieldMigration,
  // Add chatType field to chats for help chat support
  addChatTypeFieldMigration,
  // Create instance_settings table for instance-level configuration
  createInstanceSettingsTableMigration,
  // Migrate participant isActive boolean to status enum
  migrateParticipantStatusFieldMigration,
  // Add isSilentMessage field to chat_messages
  addSilentMessageFieldMigration,
  // Convert character scenario string to scenarios array
  convertScenarioToScenariosMigration,
  // Add defaultTimestampConfig field to characters
  addCharacterTimestampConfigFieldMigration,
  // Add defaultScenarioId and defaultSystemPromptId fields to characters
  addCharacterDefaultIdsFieldsMigration,
  // Add scenarioText field to chats for persisting selected scenario content
  addChatScenarioTextFieldMigration,
  // Add modelClass field to connection profiles for capability tier classification
  addConnectionProfileModelClassFieldMigration,
  // Add maxTokens field to connection profiles for budget-driven compression
  addConnectionProfileMaxTokensFieldMigration,
  // Fix memory timestamps to match source message timestamps
  fixMemoryTimestampsFromSourceMigration,
  // Add characterAvatars and avatarGenerationEnabled fields to chats
  addCharacterAvatarsFieldsMigration,
  // Add defaultAvatarGenerationEnabled field to projects
  addProjectAvatarGenerationDefaultMigration,
  // Create outfit_presets table and add archivedAt to wardrobe_items
  createOutfitPresetsAndArchiveMigration,
  // Convert all non-WebP, non-SVG images to WebP format
  convertImagesToWebPMigration,
  // Rename persona DB columns
  renamePersonaColumnsMigration,
  // Add narrationDelimiters field to roleplay_templates
  addNarrationDelimitersFieldMigration,
  // Migrate plugin roleplay templates to native built-in
  migratePluginTemplatesToNativeMigration,
  // Add defaultImageProfileId to projects for project-level image profile default
  addProjectDefaultImageProfileMigration,
  // Create character_plugin_data table for per-character per-plugin metadata
  createCharacterPluginDataTableMigration,
  // Add renderedMarkdown field to chats for Scriptorium conversation rendering
  addRenderedMarkdownFieldMigration,
  // Create conversation tables for Scriptorium (annotations + chunks)
  createConversationTablesMigration,
  // Create help_docs table for runtime-embedded help documentation
  createHelpDocsTableMigration,
  // Add document mode fields for Scriptorium Phase 3.5
  addDocumentModeFieldsMigration,
  // Add characterDocumentMountPointId field to characters
  addCharacterDocumentMountPointFieldMigration,
  // Add readPropertiesFromDocumentStore field to characters
  addReadPropertiesFromDocumentStoreFieldMigration,
  // Normalise all stored embeddings to unit length for fast cosine similarity
  normalizeEmbeddingsUnitVectorsMigration,
  // Add autoHousekeepingSettings column to chat_settings
  addAutoHousekeepingSettingsFieldMigration,
  // Add memoryExtractionLimits column to chat_settings
  addMemoryExtractionLimitsFieldMigration,
  // Add memoryExtractionConcurrency column to chat_settings
  addMemoryExtractionConcurrencyFieldMigration,
  // Move memory extraction knobs out of chat_settings into instance_settings
  migrateExtractionKnobsToInstanceSettingsMigration,
  // Add supportsImageUpload column to connection_profiles
  addProfileSupportsImageUploadFieldMigration,
  // Add Lantern image alert columns to projects and chats
  addLanternImageAlertFieldsMigration,
  // Convert project file storage into per-project Scriptorium document stores
  convertProjectFilesToDocumentStoresMigration,
  // Add systemSender column to chat_messages
  addSystemSenderFieldMigration,
  // Add allowCrossCharacterVaultReads column to chats
  addChatCrossCharacterVaultReadsFieldMigration,
  // Drop file_permissions table (LLM write approval flow retired)
  dropFilePermissionsMigration,
  // Add systemTransparency column to characters
  addCharacterSystemTransparencyFieldMigration,
  // Add officialMountPointId column to projects + backfill from `Project Files: <name>` stores
  addProjectOfficialMountPointMigration,
  // Add compositionModeDefault column to chat_settings
  addCompositionModeDefaultFieldMigration,
  // Add compiledIdentityStacks column to chats (Phase H system-prompt precompile)
  addCompiledIdentityStacksFieldMigration,
  // Add hostEvent column to chat_messages (per-character Librarian summaries)
  addHostEventFieldMigration,
  // Add systemKind column to chat_messages (Salon collapsed-bar labels)
  addSystemKindFieldMigration,
  // Backfill memories.aboutCharacterId via name-presence heuristic
  alignAboutCharacterIdMigration,
  // v2: re-run with the holder-dominance tiebreaker
  alignAboutCharacterIdV2Migration,
  // Add identity field to characters table
  addCharacterIdentityFieldMigration,
  // Add manifesto field to characters table
  addCharacterManifestoFieldMigration,
  // Re-absorb leftover project files into database-backed official store
  reabsorbLeftoverProjectFilesMigration,
  // Relink legacy files.storageKey rows to mount-blob shims (Stage-1 follow-up)
  relinkFilesToMountBlobsMigration,
  // Add requestHashes column to llm_logs (cache-stability instrumentation)
  addLLMLogsRequestHashesColumnMigration,
  // Add rawProviderUsage column to llm_logs (Layer-1 raw-usage snapshot)
  addLLMLogsRawProviderUsageColumnMigration,
  // Add autonomousRunId column to llm_logs (per-run budget accounting)
  addLLMLogsAutonomousRunIdColumnMigration,
  // Add summarization-gate tracking columns to chats (triple-gate Phase 2)
  addSummarizationGateFieldsMigration,
  // Add summaryAnchor column to chat_messages (whisper anchoring Phase 3c)
  addSummaryAnchorFieldMigration,
  // Add summaryAnchorMessageIds column to chats (edit-aware invalidation Phase 4)
  addSummaryAnchorMessageIdsFieldMigration,
  // Add Matryoshka truncation columns to embedding_profiles
  addEmbeddingProfileTruncationFieldsMigration,
  // Apply Matryoshka truncation to existing stored vectors
  applyEmbeddingProfileTruncationMigration,
  // Terminal sessions table
  addTerminalSessionsTableMigration,
  // Terminal Mode fields on chats (split-pane persistence)
  addTerminalModeFieldsMigration,
  // Add componentItemIds column to wardrobe_items (composite items)
  addWardrobeComponentItemIdsMigration,
  // Migrate outfit_presets rows into composite wardrobe_items
  migrateOutfitPresetsToCompositesMigration,
  // Convert chats.equippedOutfit slot values from UUID|null to UUID[]
  convertEquippedOutfitToArraysMigration,
  // Drop the outfit_presets table (after backup snapshot)
  dropOutfitPresetsTableMigration,
  // Drop the wardrobe_items table (after backup snapshot; gated on vault population)
  dropWardrobeItemsTableMigration,
  // Provision the global Lantern Backgrounds mount point
  provisionLanternBackgroundsMountMigration,
  // Move _general/story-backgrounds/ and root _general/generated_*.webp into Lantern Backgrounds mount
  migrateGeneralStoryBackgroundsToMountMigration,
  // Move character avatars off _general/ into each character's vault under images/
  migrateCharacterAvatarsToVaultsMigration,
  // Provision the global Quilltap Uploads mount point
  provisionUserUploadsMountMigration,
  // Sweep any remaining files under _general/ into the Quilltap Uploads mount
  migrateRemainingGeneralToUploadsMigration,
  // Provision the global Quilltap General mount point (houses general Scenarios/)
  provisionGeneralMountMigration,
  // Add customAnnouncer column to chat_messages (Insert Announcement composer button)
  addCustomAnnouncerFieldMigration,
  // Add transport column to connection_profiles + pendingExternalPrompt/Attachments to chat_messages (The Courier)
  addCourierTransportFieldsMigration,
  // Add Courier delta-mode column to connection_profiles + courierCheckpoints to chats + pendingExternalPromptFull to chat_messages
  addCourierDeltaFieldsMigration,
  // Add commonplaceSceneCache column to chats for per-target scene-state diffing
  addCommonplaceSceneCacheMigration,
  // Split doc_mount_files into content + link rows; rekey chunks to linkId
  addDocMountFileLinksMigration,
  // Add uncensoredImageDescriptionProfileId column to chat_settings (Phase 2 photos)
  addUncensoredImageDescriptionProfileFieldMigration,
  // Photo gallery Phase 3: mirror CHARACTER-tagged images into vault photos/ + atomic cutover
  migrateCharacterPhotosToVaultMigration,
  // Add opaqueContent column to chat_messages (per-chat opaque-anywhere Staff voicing)
  addOpaqueContentFieldMigration,
  // Repair drifted folderId on doc_mount_file_links rows
  repairDocMountFileLinkFolderIdsMigration,
  // Add reinforcedImportance index on memories (CLI default sort)
  addMemoriesReinforcedImportanceIndexMigration,
  // Scrub dangling relatedMemoryIds left by historical deletion paths
  repairDanglingRelatedMemoryEdgesV1Migration,
  // Add pseudoToolMode column to connection_profiles
  addPseudoToolModeFieldMigration,
  // Reconcile files.mimeType/size with the mount blob
  repairFilesMimeAndSizeFromMountBlobMigration,
  // Recompute doc_mount_blobs.sha256 from stored bytes; correct paired doc_mount_files.sha256
  repairMountBlobSha256FromBytesMigration,
  // Per-chat Concierge override (Safe/Flagged/Off-duty tri-state)
  addChatConciergeOverrideMigration,
  // Widen conciergeOverride to admit 'UNCENSORED' (four-state Concierge control)
  widenConciergeOverrideDomainMigration,
  // Add composerSpellcheck column to chat_settings (Composer spellcheck toggle)
  addComposerSpellcheckFieldMigration,
  // Add text_replacement_rules table (Layer 1.5 composer text-replacement rules)
  addTextReplacementRulesTableMigration,
  // Add textReplacementsEnabled column to chat_settings (Layer 1.5 master toggle)
  addTextReplacementsEnabledFieldMigration,
  // 4.6 private character rooms: schema substrate for autonomous-room runs and scheduling
  addAutonomousRoomsFieldsMigration,
  // 4.6 turn rotation: persist spokenThisCycle so user characters can join the rotation
  addSpokenThisCycleFieldMigration,
  // Aurora Core whisper: per-chat + per-character override columns
  addCoreWhisperFieldsMigration,
  // Aurora Core whisper: global-default column on chat_settings
  addCoreWhisperSettingsFieldMigration,
  // 4.6 private character rooms: runPausedAt for resume-excludes-paused-time wall-clock accounting
  addAutonomousRunPausedAtMigration,
  // 4.6 private character rooms: runPausedAccumMs so wall-clock excludes paused time without shifting runStartedAt
  addAutonomousRunPausedAccumMigration,
  // Thinking display: reasoningContent + reasoningSegments columns on chat_messages
  addChatMessageReasoningColumnsMigration,
  // Thinking display: showThinking (chats) + thinkingDisplay (chat_settings) columns
  addThinkingDisplayFieldsMigration,
  // Salon auto-scroll: autoScrollOnResponseComplete column on chat_settings
  addAutoScrollOnResponseCompleteFieldMigration,
  // 4.6 private character rooms: budgetExcludeCacheHits column on chats (optional all-tokens budget mode)
  addAutonomousBudgetCacheModeMigration,
  // 4.6 private character rooms: runMilestonesAnnounced column on chats (per-run pacing-nudge bitmask)
  addAutonomousRunMilestonesMigration,
  // Answer confirmation: confirmed/notes/revised/original columns on chat_messages + answerConfirmationOverride on chats
  addAnswerConfirmationColumnsMigration,
  // Carina (inline LLM queries): canBeCarina answerer flag on characters
  addCarinaFlagMigration,
  // Carina (inline LLM queries): carinaMeta provenance column on chat_messages
  addCarinaMessageMetaMigration,
  // 4.7 project store cutover
  cutoverProjectsToStoreMigration,
  // Groups: slim groups table (main DB)
  createGroupsTableMigration,
  // Groups: join tables — group_doc_mount_links + group_character_members (mount-index DB)
  createGroupJoinTablesMigration,
  // RP formatting overhaul: add kind discriminant (wrap/linePrefix) to template delimiters
  rpDelimiterKindsMigration,
  // Brahma Console: consoleConnectionProfileId column on chats (per-chat model selection)
  addConsoleConnectionProfileFieldMigration,
  // Unique connection-profile names: de-dup + unique index on (userId, lower(trim(name)))
  addConnectionProfileUniqueNameIndexMigration,
  // Scriptorium per-document policy flags on doc_mount_file_links + frontmatter backfill
  addDocMountFilePolicyFlagsMigration,
  // Commonplace recall anti-repetition: commonplaceRecallHistory ring-buffer column on chats
  addCommonplaceRecallHistoryMigration,
  // "Nothing to add" turn-skipping: turnSkippingEnabled toggle column on chats
  addTurnSkippingFieldMigration,
  // DB size reduction: re-pack stored embeddings as int8 (self-describing quantized format)
  quantizeEmbeddingsMigration,
  // Pascal the Croupier (custom pseudo-tools): pascalMeta roll-record column on chat_messages
  addPascalMessageMetaMigration,
  // Pascal's custom pseudo-tools: customTools toggle column on chat_settings
  addCustomToolsFieldMigration,
  // Episodic recall overhaul: occurredAt/narrativeTime/entities/kind on memories + chats.timelineMode
  addEpisodicMemoryFieldsMigration,
  // Story clock: backfill timestampConfig.fictionalBaseRealTime so fictional clocks advance
  anchorFictionalClockBaseMigration,
  // Scriptorium hard links: linkGroupId column on doc_mount_file_links + orphaned-content sweep
  addDocMountLinkGroupsMigration,
  // The Almanack: connectionProfileId + imageProfileId attribution columns on llm_logs
  addLLMLogsProfileColumnsMigration,
  // Layer 2.0e composer emoji: composerEmoji toggle column on chat_settings
  addComposerEmojiFieldMigration,
  // Layer 2.0u composer Unicode: composerUnicode toggle column on chat_settings
  addComposerUnicodeFieldMigration,
  // Layer 1.6 smart typography: smartTypographySettings JSON column on chat_settings
  addSmartTypographySettingsFieldMigration,
  // Section-level help search: help_doc_chunks table
  createHelpDocChunksTableMigration,
  // Per-profile multi-character [Name] turn anchor (replaces the Anthropic-only carve-out)
  addProfileMultiCharacterPrefillFieldMigration,
  // Turn that anchor off on profiles that run a thinking turn (bugs 68, 85)
  retirePrefillOnThinkingProfilesMigration,
  // Provider fallback chains: every profile can name an understudy
  addProfileFallbackFieldsMigration,
  // Chat activity: recompute lastMessageAt from character-authored messages only (bug 112)
  recomputeChatLastMessageAtMigration,
  // File tree: collapse duplicate folder rows + unique (userId, projectId, path) index (bug 114)
  collapseDuplicateFoldersMigration,
  // Realign files.sha256 with the stored bytes so FileEntries join to their mount blobs (bug 117)
  realignFileEntrySha256Migration,
  // Message route trail: routeTrail column on chat_messages (every model tried, in order)
  addRouteTrailMessageColumnMigration,
  // Fixed rotation: cycleOrderParticipantIds column on chats (the cycle's drawn speaking order)
  addCycleOrderColumnMigration,
  // Generated images: clear the "Story background for: …" / "— wardrobe portrait" labels stored as descriptions (bug 132)
  clearGeneratedImagePlaceholderDescriptionsMigration,
  // Impersonated lines in the character's own voice: impersonationVoiceRewrite toggle column on chat_settings
  addImpersonationVoiceRewriteFieldMigration,
  // Salon transcript as a subscribed read: transcriptVersion counter column on chats
  addTranscriptVersionColumnMigration,
  // Avatar configuration cache: generationKey column + index on files
  addFileGenerationKeyColumnMigration,
  // Avatar configuration cache: one image per character per configuration
  collapseDuplicateAvatarRollsMigration,
  // Salon Inform: chat_informs table (out-of-character passages handed to LLM seats)
  addChatInformsTableMigration,
  // Conversation summaries: clear the ones that are really the chat's own scenario (bug 158)
  clearScenarioSeededChatSummariesMigration,
  // Scriptorium images: re-encode untranscoded bitmaps and oversized lossless WebP
  recompressOversizedMountBlobsMigration,
  // LLM logs: store the prompt/response payloads brotli-compressed
  compressLlmLogPayloadsMigration,
  // Scriptorium transcripts: store the rendered chunk text brotli-compressed
  compressConversationChunkContentMigration,
  // Message search: the FTS5 index that replaces the LIKE scan (and unblocks
  // compressing chat_messages.content — must come before it)
  createChatMessageFtsMigration,
  // Transcripts: store the four large chat_messages text columns compressed
  compressChatMessageTextMigration,
  // Concierge refusal ledger: moderationRefusalCount / lastModerationRefusalAt on chats
  addChatRefusalLedgerMigration,
  // Concierge three states: conciergeMode / conciergeModeSetBy / conciergeModeReason on chats
  addChatConciergeModeMigration,
  // Concierge settings: chat_settings.conciergeSettings, backfilled from the retired mode
  addConciergeSettingsMigration,
  // Concierge: drop the legacy chats.conciergeOverride column
  dropChatConciergeOverrideMigration,
  // Scriptorium: drop chats.renderedMarkdown (rendered on demand now)
  dropChatRenderedMarkdownMigration,
  // Salon Inform: chat_informs.permanent (standing informs, delivered every turn)
  addChatInformsPermanentMigration,
  impersonationVoiceModeMigration,
  // Wardrobe wear ledger: the table, then a one-time seed from current outfits
  addWardrobeWearStatsTableMigration,
  seedWardrobeWearStatsMigration,
  // Wardrobe item images: chat_settings.wardrobeImageSettings
  addWardrobeImageSettingsFieldMigration,
  // Memory consolidation and tiers: hot/cold tier + digest bookkeeping
  addMemoryTiersMigration,
  // Memory: supersededAt, the cold-retention clock (bug 225)
  addMemorySupersededAtMigration,
  // Scenarios from anywhere: chats.scenarioSource / scenarioNotes
  addChatScenarioSourceMigration,
  // Memory: chats.episodeExtractionWatermarkMessageId (bug 207)
  addEpisodeExtractionWatermarkMigration,
  // Memory: recompute reinforcedImportance (count 1 equals importance, bug 216)
  recomputeReinforcedImportanceMigration,
  // Memory: re-stamp legacy UTC-midnight occurredAt at local midnight (PR 90 review)
  rezoneLegacyMemoryOccurredAtMigration,
  repairMemoryOccurredAtFromSourceMigration,
  // Memory: partial supersededById index (delete chokepoint digest scrub)
  addMemoriesSupersededByIndexMigration,
  // Memory: housekeeping settings → instance_settings.memoryMaintenance; dead memory knobs dropped
  moveMemoryMaintenanceSettingsMigration,
  // Memory: memories.embedding is the only copy; vector_entries / vector_indices dropped (Phase B)
  retireMemoryVectorEntriesMigration,
  // Memory: memory_extraction_cursors; chats watermark columns dropped (Phase D)
  addMemoryExtractionCursorsMigration,
  // Memory: the retired INTER_CHARACTER_MEMORY job rows (Phase D)
  dropInterCharacterMemoryJobsMigration,
  // Built-in TF-IDF: tfidf_vocabularies.textShapeVersion (anchor-free text shape)
  addTfidfTextShapeVersionMigration,
  dropHousekeepingConsolidationJobsMigration,
  // Pascal trigger phrases: customToolTriggers toggle column on chat_settings
  addCustomToolTriggersFieldMigration,
  // Pascal operator intervention: customToolIntervention toggle column on chat_settings
  addCustomToolInterventionFieldMigration,
  // Composer slash commands: composerSlashCommands toggle column on chat_settings
  addComposerSlashCommandsFieldMigration,
  // Composer document references: composerDocReferences toggle column on chat_settings
  addComposerDocReferencesFieldMigration,
  // Wardrobe outfit history: the table, then a one-time seed of entry 0 from current outfits
  addChatWardrobeHistoryTableMigration,
  // Wardrobe outfit history: actorToolName (the custom tool behind a Pascal change)
  addChatWardrobeHistoryToolNameMigration,
  seedChatWardrobeHistoryMigration,
  // Inventory: chats.equippedInventory (the objects each character carries)
  addChatEquippedInventoryMigration,
  // Inventory tools: characters.canManageInventory (gates the inventory_* tools)
  addCharacterInventoryFlagMigration,
  // Ariel: terminal_sessions.cols/rows (geometry for replaying a transcript, bug 255)
  addTerminalSessionGeometryMigration,
  // Memory: memories.keystone (operator-marked standing facts, inner-circle recall Part C)
  addMemoryKeystoneMigration,
  // Storyteller mode: chats.turnMode, chat_messages.storytellerBid, storyteller_rounds
  addStorytellerModeMigration,
  // Storyteller mode: llm_logs.storytellerRoundId (groups a round in the inspector)
  addLLMLogsStorytellerRoundIdColumnMigration,
  addRoleplayTemplateUnmarkedFieldsMigration,
  stripAnthropicSamplingParametersMigration,
  reindexChatMessageFtsCharacterOnlyMigration,
  addEstablishedFactFieldMigration,
  addProfileMaxImagesPerRequestMigration,
  addProfileToolResultVerbatimTurnsMigration,
  addChatAvatarTimelineTableMigration,
  addChatOpeningStateMigration,
  rekeyBuiltInRoleplayTemplatesMigration,
  backfillDeadJobCompletedAtMigration,
  symmetrizeMemoryLinksMigration,
  addConsoleWritingAssistantFieldsMigration,
  repairFilesMimeAndSizeFromMountBlobV2Migration,
  addCalliopeThemeDraftFieldMigration,
  addFileGenerationModerationColumnMigration,
  addDynamicBackgroundsSettingsFieldMigration,
  realignFileEntrySha256V2Migration,
  retirePrefillOnGatewayClaudeProfilesMigration,
  addCharacterMemoryEditFlagMigration,
  splitProfileUsageCountersMigration,
  dropChatSettingsSidebarWidthMigration,
  addAutonomousRunSpendMigration,
  addChatSettingsTimezoneMigration,
  collapseDuplicateProviderModelsMigration,
  collapseDuplicateChatDocumentsMigration,
  addFilesMountLinkIdMigration,
  moveGeneralDocFilesToStoreMigration,
  addChatDisguiseTimelineTableMigration,
  addHeldMailTableMigration,
  addChatDisguiseTimelineCharacterIndexMigration,
  rekeyAvatarRollsPromptOnlyMigration,
  addChatWebSearchProviderMigration,
  resetDefaultMultiCharacterPrefillMigration,
  repairDuplicateDefaultProfilesMigration,
  deleteContextSummaryRowsMigration,
  dropCharacterDefaultRoleplayTemplateMigration,
  dropChatShowSystemEventsOverrideMigration,
  dropUsersAuthColumnsMigration,
  foldChatSettingsIntoInstanceSettingsMigration,
  rehomeRetiredUserRowsMigration,
  addProfileUniqueNameIndexesMigration,
  dropLegacyFoldersTableMigration,
  retargetFileReferencesToLinksMigration,
  convertHeldAvatarJobsToHeldStatusMigration,
  dropChatSettingsTableMigration,
  copyFileMetadataBesideLinksMigration,
  moveFileRowFactsOntoLinksMigration,
  dropFilesTableMigration,
  addHistoryAndSceneCloseTablesMigration,
  reembedWhisperConversationChunksMigration,
  removeOutfitPresetsSnapshotMigration,
  removeWardrobeItemsSnapshotMigration,
  dropResurrectedWardrobeItemsTableMigration,
  dropResurrectedColumnsMigration,
  rebuildGroupJoinTablesNotNullIdMigration,
  normalizeUpgradedSchemaMigration,
  convertSvgBlobsToDocumentsMigration,
  addProfileCapabilityFieldsMigration,
  addCourierPendingDeliveryFieldMigration,
  addWardrobeWearStatsCreatedAtIndexMigration,
  repairDocMountMissingFolderRefsMigration,
  addAnnotationParticipantIdMigration,
  closeHeldMarkdownByFrontmatterMigration,
  closeOtherTextByFrontmatterMigration,
  addCreatedAtIndexesMigration,
  dateImportedChatSeatsMigration,
  addDrewOnClosedFileFieldMigration,
};

