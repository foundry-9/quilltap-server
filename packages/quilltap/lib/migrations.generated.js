// GENERATED FILE — DO NOT EDIT BY HAND.
// The migration list for the npm-installed CLI, read from migrations/scripts/
// by scripts/build-cli-migrations.mjs. Regenerate with `npm run build:cli-migrations`.
'use strict';

module.exports = [
  {
    "id": "add-use-native-web-search-field-v1",
    "description": "Web search decoupling"
  },
  {
    "id": "create-mount-points-v1",
    "description": "Mount points migration"
  },
  {
    "id": "fix-missing-storage-keys-v1",
    "description": "Fix missing storage keys"
  },
  {
    "id": "fix-orphan-persona-participants-v1",
    "description": "Fix orphan PERSONA participants"
  },
  {
    "id": "cleanup-orphan-file-records-v1",
    "description": "Cleanup orphan file records"
  },
  {
    "id": "add-llm-logs-collection-v1",
    "description": "LLM logs collection"
  },
  {
    "id": "sqlite-initial-schema-v1",
    "description": "SQLite initial schema"
  },
  {
    "id": "migrate-to-centralized-data-dir-v1",
    "description": "Centralized data directory migration"
  },
  {
    "id": "per-project-mount-points-v1",
    "description": "Per-project mount points"
  },
  {
    "id": "create-folder-entities-v1",
    "description": "Folder entities migration"
  },
  {
    "id": "remove-auth-tables-v1",
    "description": "Remove auth tables (single-user mode)"
  },
  {
    "id": "reencrypt-api-keys-v1",
    "description": "Re-encrypt API keys after single-user migration"
  },
  {
    "id": "add-default-image-profile-field-v1",
    "description": "Add defaultImageProfileId to characters"
  },
  {
    "id": "migrate-user-plugins-to-site-v1",
    "description": "Migrate user plugins to site plugins (single-user mode)"
  },
  {
    "id": "migrate-site-plugins-to-data-dir-v1",
    "description": "Migrate site plugins to data directory"
  },
  {
    "id": "drop-sync-tables-v1",
    "description": "Drop sync tables (sync functionality removed)"
  },
  {
    "id": "add-chat-tool-settings-fields-v1",
    "description": "Add tool settings fields to chats"
  },
  {
    "id": "add-project-tool-settings-fields-v1",
    "description": "Add default tool settings fields to projects"
  },
  {
    "id": "create-embedding-tables-v1",
    "description": "Create embedding tables for built-in TF-IDF provider"
  },
  {
    "id": "add-state-fields-v1",
    "description": "Add state fields to chats and projects"
  },
  {
    "id": "add-auto-detect-rng-field-v1",
    "description": "Add autoDetectRng field to chat_settings"
  },
  {
    "id": "add-compression-cache-field-v1",
    "description": "Add compressionCache field to chats"
  },
  {
    "id": "add-agent-mode-fields-v1",
    "description": "Add agent mode fields to chat_settings, characters, projects, and chats"
  },
  {
    "id": "add-story-backgrounds-fields-v1",
    "description": "Add story backgrounds fields to chat_settings, chats, and projects"
  },
  {
    "id": "add-chat-image-profile-field-v1",
    "description": "Add imageProfileId field to chats (move from per-participant to per-chat)"
  },
  {
    "id": "add-dangerous-content-fields-v1",
    "description": "Add dangerous content handling fields"
  },
  {
    "id": "add-chat-danger-classification-fields-v1",
    "description": "Add chat-level danger classification fields"
  },
  {
    "id": "fix-chat-updated-at-timestamps-v2",
    "description": "Fix chat updatedAt timestamps polluted by background jobs"
  },
  {
    "id": "add-character-aliases-field-v1",
    "description": "Add aliases field to characters"
  },
  {
    "id": "add-character-pronouns-field-v1",
    "description": "Add pronouns field to characters"
  },
  {
    "id": "add-character-clothing-records-field-v1",
    "description": "Add clothingRecords field to characters"
  },
  {
    "id": "fix-chat-message-counts",
    "description": "Fix chat messageCount to only count visible message bubbles"
  },
  {
    "id": "add-memory-gate-fields-v1",
    "description": "Add memory gate fields (reinforcement tracking, related links)"
  },
  {
    "id": "migrate-legacy-jsonl-files-v1",
    "description": "Migrate legacy JSONL file entries to SQLite"
  },
  {
    "id": "add-chat-message-missing-columns-v1",
    "description": "Add missing columns to chat_messages and fix empty JSON strings"
  },
  {
    "id": "normalize-vector-storage-v1",
    "description": "Normalize vector embedding storage to Float32 BLOBs"
  },
  {
    "id": "add-profile-allow-tool-use-field-v1",
    "description": "Add allowToolUse field to connection profiles"
  },
  {
    "id": "drop-mount-points-v1",
    "description": "Drop mount points system (S3 + mount point abstraction removed)"
  },
  {
    "id": "move-llm-logs-to-separate-db-v1",
    "description": "Move LLM logs to separate database"
  },
  {
    "id": "add-file-status-field-v1",
    "description": "Add fileStatus field to files table"
  },
  {
    "id": "restructure-file-storage-v1",
    "description": "Restructure file storage from old users/{userId}/... layout to new flat layout"
  },
  {
    "id": "restructure-file-storage-cleanup-v1",
    "description": "Cleanup pass for file storage restructure (category dirs, thumbnails, .DS_Store)"
  },
  {
    "id": "fix-text-embeddings-after-update-v1",
    "description": "Fix TEXT embeddings written back by update path (should be Float32 BLOBs)"
  },
  {
    "id": "add-connection-profile-sort-index-v1",
    "description": "Add sortIndex field to connection profiles for custom ordering"
  },
  {
    "id": "drop-api-key-encryption-columns-v1",
    "description": "Drop encryption columns from api_keys (ciphertext → key_value, drop iv/authTag)"
  },
  {
    "id": "decrypt-api-key-values-v1",
    "description": "Decrypt API key values left as ciphertext after column rename"
  },
  {
    "id": "drop-pepper-vault-v1",
    "description": "Drop pepper_vault table (encryption simplified)"
  },
  {
    "id": "add-whisper-target-field-v1",
    "description": "Add whisper target field to chat_messages"
  },
  {
    "id": "add-turn-queue-field-v1",
    "description": "Add turn queue field to chats for server-side turn management"
  },
  {
    "id": "add-scene-state-field-v1",
    "description": "Add scene state tracking field to chats"
  },
  {
    "id": "add-help-tools-field-v1",
    "description": "Add help tools field to characters"
  },
  {
    "id": "add-auto-lock-settings-field-v1",
    "description": "Add auto-lock settings field to chat_settings"
  },
  {
    "id": "add-chat-type-field-v1",
    "description": "Add chatType field to chats for help chat support"
  },
  {
    "id": "create-instance-settings-table-v1",
    "description": "Create instance_settings table for instance-level configuration"
  },
  {
    "id": "migrate-participant-status-field-v1",
    "description": "Migrate participant isActive boolean to status enum"
  },
  {
    "id": "add-silent-message-field-v1",
    "description": "Add isSilentMessage field to chat_messages"
  },
  {
    "id": "convert-scenario-to-scenarios-v1",
    "description": "Convert character scenario string to scenarios array"
  },
  {
    "id": "add-character-timestamp-config-field-v1",
    "description": "Add defaultTimestampConfig field to characters"
  },
  {
    "id": "add-character-default-ids-fields-v1",
    "description": "Add defaultScenarioId and defaultSystemPromptId fields to characters"
  },
  {
    "id": "add-chat-scenario-text-field-v1",
    "description": "Add scenarioText field to chats for persisting selected scenario content"
  },
  {
    "id": "add-connection-profile-model-class-field-v1",
    "description": "Add modelClass field to connection profiles for capability tier classification"
  },
  {
    "id": "add-connection-profile-max-tokens-field-v1",
    "description": "Add maxTokens field to connection profiles for budget-driven compression"
  },
  {
    "id": "fix-memory-timestamps-from-source-v1",
    "description": "Fix memory timestamps to match source message timestamps"
  },
  {
    "id": "create-wardrobe-items-table-v1",
    "description": "Create wardrobe_items table for modular wardrobe system"
  },
  {
    "id": "add-equipped-outfit-field-v1",
    "description": "Add equippedOutfit field to chats for per-character outfit tracking"
  },
  {
    "id": "add-character-wardrobe-flags-v1",
    "description": "Add canDressThemselves and canCreateOutfits flags to characters"
  },
  {
    "id": "migrate-clothing-records-to-wardrobe-v1",
    "description": "Migrate existing clothing records to wardrobe_items table"
  },
  {
    "id": "add-pending-outfit-notifications-field-v1",
    "description": "Add pendingOutfitNotifications field to chats"
  },
  {
    "id": "add-character-avatars-fields-v1",
    "description": "Add characterAvatars and avatarGenerationEnabled fields to chats"
  },
  {
    "id": "add-project-avatar-generation-default-v1",
    "description": "Add defaultAvatarGenerationEnabled field to projects"
  },
  {
    "id": "create-outfit-presets-and-archive-v1",
    "description": "Create outfit_presets table and add archivedAt to wardrobe_items"
  },
  {
    "id": "convert-images-to-webp-v1",
    "description": "Convert all non-WebP, non-SVG images to WebP format"
  },
  {
    "id": "rename-persona-columns-v1",
    "description": "Rename persona DB columns (personaLinks → partnerLinks, drop memories.personaId)"
  },
  {
    "id": "add-narration-delimiters-field-v1",
    "description": "Add narrationDelimiters field to roleplay_templates"
  },
  {
    "id": "migrate-plugin-templates-to-native-v1",
    "description": "Migrate plugin roleplay templates to native built-in, rename annotationButtons to delimiters"
  },
  {
    "id": "add-project-default-image-profile-v1",
    "description": "Add defaultImageProfileId to projects for project-level image profile default"
  },
  {
    "id": "create-character-plugin-data-table-v1",
    "description": "Create character_plugin_data table for per-character per-plugin metadata"
  },
  {
    "id": "add-rendered-markdown-field-v1",
    "description": "Add renderedMarkdown field to chats for Scriptorium conversation rendering"
  },
  {
    "id": "create-conversation-tables-v1",
    "description": "Create conversation tables for Scriptorium (annotations + chunks)"
  },
  {
    "id": "create-help-docs-table-v1",
    "description": "Create help_docs table for runtime-embedded help documentation"
  },
  {
    "id": "add-document-mode-fields-v1",
    "description": "Add document mode fields for Scriptorium Phase 3.5"
  },
  {
    "id": "add-character-document-mount-point-field-v1",
    "description": "Add characterDocumentMountPointId field to characters"
  },
  {
    "id": "add-read-properties-from-document-store-field-v1",
    "description": "Add readPropertiesFromDocumentStore field to characters"
  },
  {
    "id": "normalize-embeddings-unit-vectors-v1",
    "description": "Normalise all stored embeddings to unit length for fast cosine similarity"
  },
  {
    "id": "add-auto-housekeeping-settings-field-v1",
    "description": "Add autoHousekeepingSettings column to chat_settings"
  },
  {
    "id": "add-memory-extraction-limits-field-v1",
    "description": "Add memoryExtractionLimits column to chat_settings"
  },
  {
    "id": "add-memory-extraction-concurrency-field-v1",
    "description": "Add memoryExtractionConcurrency column to chat_settings"
  },
  {
    "id": "migrate-extraction-knobs-to-instance-settings-v1",
    "description": "Move memory extraction knobs out of chat_settings into instance_settings"
  },
  {
    "id": "add-profile-supports-image-upload-field-v1",
    "description": "Add supportsImageUpload column to connection_profiles (per-profile vision capability)"
  },
  {
    "id": "add-lantern-image-alert-fields-v1",
    "description": "Add Lantern image alert columns to projects and chats"
  },
  {
    "id": "convert-project-files-to-document-stores-v1",
    "description": "Convert project file storage into per-project Scriptorium document stores"
  },
  {
    "id": "add-system-sender-field-v1",
    "description": "Add systemSender column to chat_messages for personified-feature announcements"
  },
  {
    "id": "add-chat-cross-character-vault-reads-field-v1",
    "description": "Add allowCrossCharacterVaultReads column to chats"
  },
  {
    "id": "drop-file-permissions-v1",
    "description": "Drop file_permissions table (LLM write approval flow retired)"
  },
  {
    "id": "add-character-system-transparency-field-v1",
    "description": "Add systemTransparency column to characters"
  },
  {
    "id": "add-project-official-mount-point-v1",
    "description": "Add officialMountPointId column to projects + backfill from `Project Files: <name>` stores"
  },
  {
    "id": "add-composition-mode-default-field-v1",
    "description": "Add compositionModeDefault column to chat_settings"
  },
  {
    "id": "add-compiled-identity-stacks-field-v1",
    "description": "Add compiledIdentityStacks column to chats (Phase H system-prompt precompile)"
  },
  {
    "id": "add-host-event-field-v1",
    "description": "Add hostEvent column to chat_messages (per-character Librarian summaries)"
  },
  {
    "id": "add-system-kind-field-v1",
    "description": "Add systemKind column to chat_messages (Salon collapsed-bar labels)"
  },
  {
    "id": "align-about-character-id-v1",
    "description": "Backfill memories.aboutCharacterId via name-presence heuristic"
  },
  {
    "id": "align-about-character-id-v2",
    "description": "Re-run aboutCharacterId alignment with the holder-dominance tiebreaker"
  },
  {
    "id": "add-character-identity-field-v1",
    "description": "Add identity field to characters table"
  },
  {
    "id": "add-character-manifesto-field-v1",
    "description": "Add manifesto field to characters table"
  },
  {
    "id": "add-character-archive-fields-v1",
    "description": "Add archive fields to characters for tombstone support"
  },
  {
    "id": "reabsorb-leftover-project-files-v1",
    "description": "Re-absorb leftover project files into database-backed official store"
  },
  {
    "id": "relink-files-to-mount-blobs-v1",
    "description": "Relink legacy files.storageKey rows to mount-blob shims (Stage-1 follow-up)"
  },
  {
    "id": "add-llm-logs-request-hashes-column-v1",
    "description": "Add requestHashes column to llm_logs (cache-stability instrumentation)"
  },
  {
    "id": "add-llm-logs-raw-provider-usage-column-v1",
    "description": "Add rawProviderUsage column to llm_logs (Layer-1 raw-usage snapshot)"
  },
  {
    "id": "add-llm-logs-autonomous-run-id-column-v1",
    "description": "add-llm-logs-autonomous-run-id-column-v1"
  },
  {
    "id": "add-summarization-gate-fields-v1",
    "description": "Add summarization-gate tracking columns to chats (triple-gate Phase 2)"
  },
  {
    "id": "add-summary-anchor-field-v1",
    "description": "Add summaryAnchor column to chat_messages (whisper anchoring Phase 3c)"
  },
  {
    "id": "add-summary-anchor-message-ids-field-v1",
    "description": "Add summaryAnchorMessageIds column to chats (edit-aware invalidation Phase 4)"
  },
  {
    "id": "add-embedding-profile-truncation-fields-v1",
    "description": "Add truncateToDimensions + normalizeL2 columns to embedding_profiles (Matryoshka)"
  },
  {
    "id": "apply-embedding-profile-truncation-v1",
    "description": "Apply Matryoshka truncation to existing stored vectors so they match the active profile"
  },
  {
    "id": "add-terminal-sessions-table-v1",
    "description": "Terminal sessions table for in-chat terminal feature"
  },
  {
    "id": "add-terminal-mode-fields-v1",
    "description": "Terminal Mode fields on chats (split-pane persistence)"
  },
  {
    "id": "add-wardrobe-component-item-ids-v1",
    "description": "Add componentItemIds column to wardrobe_items (composite items)"
  },
  {
    "id": "migrate-outfit-presets-to-composites-v1",
    "description": "Migrate outfit_presets rows into composite wardrobe_items"
  },
  {
    "id": "convert-equipped-outfit-to-arrays-v1",
    "description": "Convert chats.equippedOutfit slot values from UUID|null to UUID[]"
  },
  {
    "id": "drop-outfit-presets-table-v1",
    "description": "Drop the outfit_presets table (after backup snapshot)"
  },
  {
    "id": "drop-wardrobe-items-table-v1",
    "description": "Drop the wardrobe_items table (after backup snapshot; gated on vault population)"
  },
  {
    "id": "provision-lantern-backgrounds-mount-v1",
    "description": "Provision the global Lantern Backgrounds mount point"
  },
  {
    "id": "migrate-general-story-backgrounds-to-mount-v1",
    "description": "Move _general/story-backgrounds/ and root _general/generated_*.webp into Lantern Backgrounds mount"
  },
  {
    "id": "migrate-character-avatars-to-vaults-v1",
    "description": "Move character avatars off _general/ into each character's vault under images/"
  },
  {
    "id": "provision-user-uploads-mount-v1",
    "description": "Provision the global Quilltap Uploads mount point"
  },
  {
    "id": "migrate-remaining-general-to-uploads-v1",
    "description": "Sweep any remaining files under _general/ into the Quilltap Uploads mount"
  },
  {
    "id": "provision-general-mount-v1",
    "description": "Provision the global Quilltap General mount point (houses general Scenarios/)"
  },
  {
    "id": "add-custom-announcer-field-v1",
    "description": "Add customAnnouncer column to chat_messages (Insert Announcement composer button)"
  },
  {
    "id": "add-courier-transport-fields-v1",
    "description": "Add transport column to connection_profiles + pendingExternalPrompt/Attachments columns to chat_messages (The Courier)"
  },
  {
    "id": "add-courier-delta-fields-v1",
    "description": "Add Courier delta-mode column to connection_profiles + courierCheckpoints to chats + pendingExternalPromptFull to chat_messages"
  },
  {
    "id": "add-commonplace-scene-cache-v1",
    "description": "Add commonplaceSceneCache column to chats for per-target scene-state diffing"
  },
  {
    "id": "add-doc-mount-file-links-v1",
    "description": "Split doc_mount_files into content + link rows; rekey chunks to linkId"
  },
  {
    "id": "add-uncensored-image-description-profile-field-v1",
    "description": "Add uncensoredImageDescriptionProfileId column to chat_settings (Phase 2 photos)"
  },
  {
    "id": "migrate-character-photos-to-vault-v1",
    "description": "Photo gallery Phase 3: mirror CHARACTER-tagged images into each character's vault photos/ folder + atomic cutover"
  },
  {
    "id": "add-opaque-content-field-v1",
    "description": "Add opaqueContent column to chat_messages (per-chat opaque-anywhere Staff voicing)"
  },
  {
    "id": "repair-doc-mount-file-link-folderids-v1",
    "description": "Repair drifted folderId on doc_mount_file_links rows"
  },
  {
    "id": "add-memories-reinforced-importance-index-v1",
    "description": "Add reinforcedImportance index on memories (CLI default sort)"
  },
  {
    "id": "repair-dangling-related-memory-edges-v1",
    "description": "Scrub dangling relatedMemoryIds left by historical deletion paths"
  },
  {
    "id": "add-pseudo-tool-mode-field-v1",
    "description": "Add pseudoToolMode column to connection_profiles (selects native/simple-json/text-block pseudo-tool surface)"
  },
  {
    "id": "repair-files-mime-and-size-from-mount-blob-v1",
    "description": "Reconcile files.mimeType/size with the mount blob (bridges transcode bitmaps to WebP; the FileEntry must reflect what is on disk)"
  },
  {
    "id": "repair-mount-blob-sha256-from-bytes-v1",
    "description": "Recompute doc_mount_blobs.sha256 from stored bytes; upload paths recorded input-bytes hash instead of stored-bytes hash"
  },
  {
    "id": "add-chat-concierge-override-v1",
    "description": "Per-chat Concierge override (Safe/Flagged/Off-duty tri-state)"
  },
  {
    "id": "widen-concierge-override-domain-v1",
    "description": "Widen conciergeOverride to admit 'UNCENSORED' (four-state Concierge control)"
  },
  {
    "id": "add-composer-spellcheck-field-v1",
    "description": "Add composerSpellcheck column to chat_settings (Composer spellcheck toggle)"
  },
  {
    "id": "add-text-replacement-rules-table-v1",
    "description": "Add text_replacement_rules table (Layer 1.5 composer text-replacement rules)"
  },
  {
    "id": "add-text-replacements-enabled-field-v1",
    "description": "Add textReplacementsEnabled column to chat_settings (Layer 1.5 master toggle)"
  },
  {
    "id": "cutover-characters-to-vault-v1",
    "description": "4.6 character vault cutover: move every content field into the vault and drop the DB columns"
  },
  {
    "id": "add-autonomous-rooms-fields-v1",
    "description": "4.6 private character rooms: schema substrate for autonomous-room runs and scheduling"
  },
  {
    "id": "add-spoken-this-cycle-field-v1",
    "description": "4.6 turn rotation: persist spokenThisCycle so user characters can join the rotation"
  },
  {
    "id": "add-core-whisper-fields-v1",
    "description": "Aurora Core whisper: per-chat + per-character override columns"
  },
  {
    "id": "add-core-whisper-settings-field-v1",
    "description": "Aurora Core whisper: global-default column on chat_settings (companion to the override columns above)"
  },
  {
    "id": "add-autonomous-run-paused-at-v1",
    "description": "4.6 private character rooms: runPausedAt for resume-excludes-paused-time wall-clock accounting"
  },
  {
    "id": "add-autonomous-run-paused-accum-v1",
    "description": "4.6 private character rooms: runPausedAccumMs so wall-clock excludes paused time without shifting runStartedAt"
  },
  {
    "id": "drop-character-scenario-column-v1",
    "description": "Drop the dead singular scenario column from characters (legacy of the scenarios[] array)"
  },
  {
    "id": "add-chat-message-reasoning-columns-v1",
    "description": "Thinking display: reasoningContent + reasoningSegments columns on chat_messages"
  },
  {
    "id": "add-thinking-display-fields-v1",
    "description": "Thinking display: showThinking column on chats + thinkingDisplay column on chat_settings"
  },
  {
    "id": "add-auto-scroll-on-response-complete-field-v1",
    "description": "Add autoScrollOnResponseComplete column to chat_settings (Salon auto-scroll toggle)"
  },
  {
    "id": "add-autonomous-budget-cache-mode-v1",
    "description": "4.6 private character rooms: budgetExcludeCacheHits column on chats (optional all-tokens budget mode)"
  },
  {
    "id": "add-autonomous-run-milestones-v1",
    "description": "4.6 private character rooms: runMilestonesAnnounced column on chats (per-run pacing-nudge bitmask)"
  },
  {
    "id": "add-answer-confirmation-columns-v2",
    "description": "add-answer-confirmation-columns-v2"
  },
  {
    "id": "add-carina-flag-v1",
    "description": "Carina (inline LLM queries): canBeCarina answerer flag on characters"
  },
  {
    "id": "add-carina-message-meta-v1",
    "description": "Carina (inline LLM queries): carinaMeta provenance column on chat_messages"
  },
  {
    "id": "cutover-projects-to-store-v1",
    "description": "4.7 project store cutover: move every project field into its official store and drop the DB columns (incl. userId)"
  },
  {
    "id": "create-groups-table-v1",
    "description": "Groups: slim groups table (main DB)"
  },
  {
    "id": "create-group-join-tables-v1",
    "description": "Groups: join tables — group_doc_mount_links + group_character_members (mount-index DB)"
  },
  {
    "id": "rp-delimiter-kinds-v1",
    "description": "RP formatting overhaul: add kind discriminant (wrap/linePrefix) to template delimiters"
  },
  {
    "id": "add-console-connection-profile-field-v1",
    "description": "Brahma Console: consoleConnectionProfileId column on chats (per-chat model selection)"
  },
  {
    "id": "add-connection-profile-unique-name-index-v1",
    "description": "Unique connection-profile names: de-dup + unique index on (userId, lower(trim(name)))"
  },
  {
    "id": "add-doc-mount-file-policy-flags-v1",
    "description": "Scriptorium per-document policy: allowEmbed / allowCharacterRead / allowCharacterWrite columns + frontmatter backfill"
  },
  {
    "id": "add-commonplace-recall-history-v1",
    "description": "Commonplace recall anti-repetition: commonplaceRecallHistory ring-buffer column on chats"
  },
  {
    "id": "add-turn-skipping-field-v1",
    "description": "\"Nothing to add\" turn-skipping: turnSkippingEnabled toggle column on chats"
  },
  {
    "id": "quantize-embeddings-v1",
    "description": "DB size reduction: re-pack stored embeddings as int8 (self-describing quantized format)"
  },
  {
    "id": "add-pascal-message-meta-v1",
    "description": "Pascal the Croupier (custom pseudo-tools): pascalMeta roll-record column on chat_messages"
  },
  {
    "id": "add-custom-tools-field-v1",
    "description": "Pascal's custom pseudo-tools: customTools toggle column on chat_settings"
  },
  {
    "id": "add-episodic-memory-fields-v1",
    "description": "Episodic recall overhaul: occurredAt/narrativeTime/entities/kind on memories + chats.timelineMode"
  },
  {
    "id": "anchor-fictional-clock-base-v1",
    "description": "Story clock: backfill timestampConfig.fictionalBaseRealTime so fictional clocks advance"
  },
  {
    "id": "add-doc-mount-link-groups-v1",
    "description": "Scriptorium hard links: linkGroupId column on doc_mount_file_links + orphaned-content sweep"
  },
  {
    "id": "add-llm-logs-profile-columns-v1",
    "description": "The Almanack: connectionProfileId + imageProfileId attribution columns on llm_logs"
  },
  {
    "id": "add-composer-emoji-field-v1",
    "description": "add-composer-emoji-field-v1"
  },
  {
    "id": "add-composer-unicode-field-v1",
    "description": "add-composer-unicode-field-v1"
  },
  {
    "id": "add-smart-typography-settings-field-v1",
    "description": "add-smart-typography-settings-field-v1"
  },
  {
    "id": "create-help-doc-chunks-table-v1",
    "description": "create-help-doc-chunks-table-v1"
  },
  {
    "id": "add-profile-multi-character-prefill-field-v1",
    "description": "Per-profile multi-character [Name] turn anchor: multiCharacterPrefill column on connection_profiles"
  },
  {
    "id": "retire-prefill-on-thinking-profiles-v1",
    "description": "Turn that anchor off on profiles that run a thinking turn (bugs 68, 85)"
  },
  {
    "id": "add-profile-fallback-fields-v1",
    "description": "Provider fallback chains: fallbackProfileId + allowTierFallback on connection_profiles"
  },
  {
    "id": "recompute-chat-last-message-at-v1",
    "description": "recompute-chat-last-message-at-v1"
  },
  {
    "id": "collapse-duplicate-folders-v1",
    "description": "collapse-duplicate-folders-v1"
  },
  {
    "id": "realign-file-entry-sha256-v1",
    "description": "files.sha256 must name the bytes on disk, not the pre-transcode input (bug 117)"
  },
  {
    "id": "add-route-trail-message-column-v1",
    "description": "Message route trail: routeTrail column on chat_messages (every model tried, in order)"
  },
  {
    "id": "add-cycle-order-column-v1",
    "description": "Fixed rotation: cycleOrderParticipantIds column on chats (the cycle's drawn speaking order)"
  },
  {
    "id": "clear-generated-image-placeholder-descriptions-v1",
    "description": "Generated images: clear the \"Story background for: …\" / \"— wardrobe portrait\" labels stored as descriptions (bug 132)"
  },
  {
    "id": "add-impersonation-voice-rewrite-field-v1",
    "description": "Impersonated lines in the character's own voice: impersonationVoiceRewrite toggle column on chat_settings"
  },
  {
    "id": "add-transcript-version-column-v1",
    "description": "add-transcript-version-column-v1"
  },
  {
    "id": "add-file-generation-key-column-v1",
    "description": "add-file-generation-key-column-v1"
  },
  {
    "id": "collapse-duplicate-avatar-rolls-v1",
    "description": "collapse-duplicate-avatar-rolls-v1"
  },
  {
    "id": "add-chat-informs-table-v1",
    "description": "Salon Inform: chat_informs table (out-of-character passages handed to LLM seats)"
  },
  {
    "id": "clear-scenario-seeded-chat-summaries-v1",
    "description": "clear-scenario-seeded-chat-summaries-v1"
  },
  {
    "id": "recompress-oversized-mount-blobs-v1",
    "description": "recompress-oversized-mount-blobs-v1"
  },
  {
    "id": "compress-llm-log-payloads-v1",
    "description": "compress-llm-log-payloads-v1"
  },
  {
    "id": "compress-conversation-chunk-content-v1",
    "description": "compress-conversation-chunk-content-v1"
  },
  {
    "id": "create-chat-message-fts-v1",
    "description": "create-chat-message-fts-v1"
  },
  {
    "id": "compress-chat-message-text-v1",
    "description": "compress-chat-message-text-v1"
  },
  {
    "id": "add-chat-refusal-ledger-v1",
    "description": "Concierge refusal ledger: moderationRefusalCount / lastModerationRefusalAt on chats"
  },
  {
    "id": "add-chat-concierge-mode-v1",
    "description": "add-chat-concierge-mode-v1"
  },
  {
    "id": "add-concierge-settings-v1",
    "description": "Concierge phase 4: the Concierge's own settings object, and the legacy override column dropped"
  },
  {
    "id": "drop-chat-concierge-override-v1",
    "description": "drop-chat-concierge-override-v1"
  },
  {
    "id": "drop-chat-rendered-markdown-v1",
    "description": "Scriptorium: transcripts rendered on demand; drop the stored copy"
  },
  {
    "id": "add-chat-informs-permanent-v1",
    "description": "add-chat-informs-permanent-v1"
  },
  {
    "id": "impersonation-voice-mode-v1",
    "description": "Impersonated lines: impersonationVoiceRewrite (on/off) → impersonationVoiceMode (off / ask / always)"
  },
  {
    "id": "add-wardrobe-wear-stats-table-v1",
    "description": "Wardrobe wear ledger: wardrobe_wear_stats table, then a one-time seed from current outfits"
  },
  {
    "id": "seed-wardrobe-wear-stats-v1",
    "description": "seed-wardrobe-wear-stats-v1"
  },
  {
    "id": "add-wardrobe-image-settings-field-v1",
    "description": "Wardrobe item images: chat_settings.wardrobeImageSettings (the designated image profile)"
  },
  {
    "id": "add-memory-tiers-v1",
    "description": "Memory consolidation and tiers: hot/cold tier + digest bookkeeping on memories, fold-grain OTHER watermark on chats"
  },
  {
    "id": "add-memory-superseded-at-v1",
    "description": "Memory: supersededAt, the cold-retention clock that link rewrites cannot reset (bug 225)"
  },
  {
    "id": "add-chat-scenario-source-v1",
    "description": "Scenarios from anywhere: chats.scenarioSource / scenarioNotes (where each chat's scene was found)"
  },
  {
    "id": "add-episode-extraction-watermark-v1",
    "description": "Memory: the fold-time episode pass watermark (bug 207)"
  },
  {
    "id": "recompute-reinforced-importance-v1",
    "description": "Memory: recompute reinforcedImportance with the count-1-equals-importance formula (bug 216)"
  },
  {
    "id": "rezone-legacy-memory-occurred-at-v1",
    "description": "rezone-legacy-memory-occurred-at-v1"
  },
  {
    "id": "repair-memory-occurred-at-from-source-v1",
    "description": "Memory: event time re-derived from the source message where the 4.9 backfill fell back to the write time (#739)"
  },
  {
    "id": "add-memories-superseded-by-index-v1",
    "description": "Memory: partial supersededById index for the delete chokepoint's digest scrub"
  },
  {
    "id": "move-memory-maintenance-settings-v1",
    "description": "Memory: housekeeping settings into instance_settings.memoryMaintenance; dead knobs dropped (refactor phase A)"
  },
  {
    "id": "retire-memory-vector-entries-v1",
    "description": "retire-memory-vector-entries-v1"
  },
  {
    "id": "add-memory-extraction-cursors-v1",
    "description": "Memory: extraction cursors table; fold-pass watermark columns dropped (refactor phase D)"
  },
  {
    "id": "drop-inter-character-memory-jobs-v1",
    "description": "drop-inter-character-memory-jobs-v1"
  },
  {
    "id": "add-tfidf-text-shape-version-v1",
    "description": "add-tfidf-text-shape-version-v1"
  },
  {
    "id": "drop-housekeeping-consolidation-jobs-v1",
    "description": "Memory: MEMORY_HOUSEKEEPING / MEMORY_CONSOLIDATION folded into MEMORY_MAINTENANCE (refactor phase F)"
  },
  {
    "id": "add-custom-tool-triggers-field-v1",
    "description": "Pascal trigger phrases: customToolTriggers toggle column on chat_settings"
  },
  {
    "id": "add-custom-tool-intervention-field-v1",
    "description": "Pascal operator intervention: customToolIntervention toggle column on chat_settings"
  },
  {
    "id": "add-composer-slash-commands-field-v1",
    "description": "Composer slash commands: composerSlashCommands toggle column on chat_settings"
  },
  {
    "id": "add-composer-doc-references-field-v1",
    "description": "Composer document references: composerDocReferences toggle column on chat_settings"
  },
  {
    "id": "add-chat-wardrobe-history-table-v1",
    "description": "add-chat-wardrobe-history-table-v1"
  },
  {
    "id": "add-chat-wardrobe-history-tool-name-v1",
    "description": "add-chat-wardrobe-history-tool-name-v1"
  },
  {
    "id": "seed-chat-wardrobe-history-v1",
    "description": "seed-chat-wardrobe-history-v1"
  },
  {
    "id": "add-chat-equipped-inventory-v1",
    "description": "add-chat-equipped-inventory-v1"
  },
  {
    "id": "add-character-inventory-flag-v1",
    "description": "add-character-inventory-flag-v1"
  },
  {
    "id": "add-terminal-session-geometry-v1",
    "description": "add-terminal-session-geometry-v1"
  },
  {
    "id": "add-memory-keystone-v1",
    "description": "add-memory-keystone-v1"
  },
  {
    "id": "add-storyteller-mode-v1",
    "description": "add-storyteller-mode-v1"
  },
  {
    "id": "add-llm-logs-storyteller-round-id-column-v1",
    "description": "add-llm-logs-storyteller-round-id-column-v1"
  },
  {
    "id": "add-roleplay-template-unmarked-fields-v1",
    "description": "Novel template: roleplay_templates.unmarkedStyle / markdownAsterisks"
  },
  {
    "id": "strip-anthropic-sampling-parameters-v1",
    "description": "strip-anthropic-sampling-parameters-v1"
  },
  {
    "id": "reindex-chat-message-fts-character-only-v1",
    "description": "Global search: drop Staff messages and announcement bubbles from the message index (#121)"
  },
  {
    "id": "add-established-fact-field-v1",
    "description": "Deus Ex Machina: chat_messages.isEstablishedFact (operator lines posted as established fact)"
  },
  {
    "id": "add-profile-max-images-per-request-v1",
    "description": "Vision input cap: connection_profiles.maxImagesPerRequest"
  },
  {
    "id": "add-profile-tool-result-verbatim-turns-v1",
    "description": "Tool-result elision window: connection_profiles.toolResultVerbatimTurns"
  },
  {
    "id": "add-chat-avatar-timeline-table-v1",
    "description": "add-chat-avatar-timeline-table-v1"
  },
  {
    "id": "add-chat-opening-state-v1",
    "description": "add-chat-opening-state-v1"
  },
  {
    "id": "rekey-built-in-roleplay-templates-v1",
    "description": "rekey-built-in-roleplay-templates-v1"
  },
  {
    "id": "backfill-dead-job-completed-at-v1",
    "description": "backfill-dead-job-completed-at-v1"
  },
  {
    "id": "symmetrize-memory-links-v1",
    "description": "symmetrize-memory-links-v1"
  },
  {
    "id": "add-console-writing-assistant-fields-v1",
    "description": "Brahma Console Writing Assistant: consoleMode + consoleContext on chats"
  },
  {
    "id": "repair-files-mime-and-size-from-mount-blob-v2",
    "description": "Files: mimeType / size realigned after the 4.10 blob re-encode left them stale"
  },
  {
    "id": "add-calliope-theme-draft-field-v1",
    "description": "add-calliope-theme-draft-field-v1"
  },
  {
    "id": "add-file-generation-moderation-column-v1",
    "description": "Files: generationModeration (how a generated picture's provider came to draw it)"
  },
  {
    "id": "add-dynamic-backgrounds-settings-field-v1",
    "description": "Dynamic backgrounds: chat_settings.dynamicBackgrounds (the page-background collage)"
  },
  {
    "id": "realign-file-entry-sha256-v2",
    "description": "Files: sha256 realigned again for generated images that took the provider's raw-bytes hash"
  },
  {
    "id": "retire-prefill-on-gateway-claude-profiles-v1",
    "description": "The [Name] prefill off on profiles reaching Claude through another provider"
  },
  {
    "id": "add-character-memory-edit-flag-v1",
    "description": "add-character-memory-edit-flag-v1"
  },
  {
    "id": "split-profile-usage-counters-v1",
    "description": "split-profile-usage-counters-v1"
  },
  {
    "id": "drop-chat-settings-sidebar-width-v1",
    "description": "Chat settings: drop the unused sidebarWidth column"
  },
  {
    "id": "add-autonomous-run-spend-v1",
    "description": "Autonomous rooms: chats.runSpendUSD (the run's estimated spend, for the spend cap)"
  },
  {
    "id": "add-chat-settings-timezone-v1",
    "description": "Chat settings: the timezone column the instance default time zone never had"
  },
  {
    "id": "collapse-duplicate-provider-models-v1",
    "description": "Provider models: one row per (provider, modelType, modelId, baseUrl), unique-indexed (#414)"
  },
  {
    "id": "collapse-duplicate-chat-documents-v1",
    "description": "Chat documents: one row per document per chat, the store compared through COALESCE (#414)"
  },
  {
    "id": "add-files-mount-link-id-v1",
    "description": "Files: the document-store link a mount-blob row's write created (#401)"
  },
  {
    "id": "move-general-doc-files-to-store-v1",
    "description": "Document stores: the loose _general/ files moved into the Quilltap General store (#402)"
  },
  {
    "id": "add-chat-disguise-timeline-table-v1",
    "description": "add-chat-disguise-timeline-table-v1"
  },
  {
    "id": "add-held-mail-table-v1",
    "description": "add-held-mail-table-v1"
  },
  {
    "id": "add-chat-disguise-timeline-character-index-v1",
    "description": "Disguises: a characterId index on chat_disguise_timeline (per-character reads and deletes)"
  },
  {
    "id": "rekey-avatar-rolls-prompt-only-v1",
    "description": "Avatar configuration cache: keys become the prompt alone (no image profile or model)"
  },
  {
    "id": "add-chat-web-search-provider-v1",
    "description": "add-chat-web-search-provider-v1"
  },
  {
    "id": "reset-default-multi-character-prefill-v1",
    "description": "reset-default-multi-character-prefill-v1"
  },
  {
    "id": "repair-duplicate-default-profiles-v1",
    "description": "Profiles: one default per kind, the one already in use (#512)"
  },
  {
    "id": "delete-context-summary-rows-v1",
    "description": "Chat messages: delete the unread context-summary rows (4.17 data-model leftovers, Phase 4)"
  },
  {
    "id": "drop-character-default-roleplay-template-v1",
    "description": "Characters, chats, users: drop the dead columns (4.17 data-model leftovers, Phase 5)"
  },
  {
    "id": "drop-chat-show-system-events-override-v1",
    "description": "drop-chat-show-system-events-override-v1"
  },
  {
    "id": "drop-users-auth-columns-v1",
    "description": "drop-users-auth-columns-v1"
  },
  {
    "id": "fold-chat-settings-into-instance-settings-v1",
    "description": "Instance settings: fold the chat_settings row into instance_settings keys (4.17 settings spec, Phase 3)"
  },
  {
    "id": "rehome-retired-user-rows-v1",
    "description": "Owner rows: give rows saved under a retired user id to the single user (4.17 data-model leftovers, Phase 7)"
  },
  {
    "id": "add-profile-unique-name-indexes-v1",
    "description": "add-profile-unique-name-indexes-v1"
  },
  {
    "id": "drop-legacy-folders-table-v1",
    "description": "Files: drop the legacy folders table nothing reads (4.17 file identity, Phase 2)"
  },
  {
    "id": "retarget-file-references-to-links-v1",
    "description": "Files: stored references re-addressed to link ids, with aliases for the retired ids (4.17 file identity, Phase 4)"
  },
  {
    "id": "convert-held-avatar-jobs-to-held-status-v1",
    "description": "Background jobs: avatar refreshes held for the next turn get the HELD status (#598)"
  },
  {
    "id": "drop-chat-settings-table-v1",
    "description": "Instance settings: drop the chat_settings table the 4.17 fold froze (4.17 settings spec, Phase 7)"
  },
  {
    "id": "copy-file-metadata-beside-links-v1",
    "description": "Files: copy each files row's metadata beside its document-store link (link meta and subjects)"
  },
  {
    "id": "move-file-row-facts-onto-links-v1",
    "description": "Files: move each files row's caption, project and re-filed folder onto its link; archive bundles get sidecars"
  },
  {
    "id": "drop-files-table-v1",
    "description": "Files: drop the retired files table once every row is accounted for"
  },
  {
    "id": "add-history-and-scene-close-tables-v1",
    "description": "The running history and scene closes: histories, sweep cursors, filings, the close ledger"
  },
  {
    "id": "reembed-whisper-conversation-chunks-v1",
    "description": "Scriptorium: chunks holding a whisper re-embedded from the room's view (#698)"
  },
  {
    "id": "remove-outfit-presets-snapshot-v1",
    "description": "Remove the cleartext snapshot the outfit-presets table drop left on disk (#752)"
  },
  {
    "id": "remove-wardrobe-items-snapshot-v1",
    "description": "Remove the cleartext snapshot the wardrobe-items table drop left on disk, unless it may be the only copy of a wardrobe (#752)"
  },
  {
    "id": "drop-resurrected-wardrobe-items-table-v1",
    "description": "Drop an empty wardrobe_items table a lazy table ensure re-created after its drop (#766)"
  },
  {
    "id": "drop-resurrected-columns-v1",
    "description": "Drop empty characters/chats columns an add-column migration put back after their drop (#767)"
  },
  {
    "id": "rebuild-group-join-tables-not-null-id-v1",
    "description": "Rebuild the group join tables with the NOT NULL id a new instance has (#767)"
  },
  {
    "id": "normalize-upgraded-schema-v1",
    "description": "Rebuild tables whose columns differ from a new instance's, respell indexes, drop quilltap_meta and idx_doc_mount_folders_mp"
  },
  {
    "id": "convert-svg-blobs-to-documents-v1",
    "description": "Scriptorium: standalone .svg blobs in database stores become text documents (#768)"
  },
  {
    "id": "add-profile-capability-fields-v1",
    "description": "Connection profiles: capability and modelClassSource, and derived classes re-derived (#776)"
  },
  {
    "id": "add-courier-pending-delivery-field-v1",
    "description": "The Courier: chat_messages.pendingExternalDelivery, the informs and mail alerts a parked turn owes (#870)"
  },
  {
    "id": "add-wardrobe-wear-stats-created-at-index-v1",
    "description": "wardrobe_wear_stats: the createdAt index an upgraded instance could lack (#987)"
  },
  {
    "id": "repair-doc-mount-missing-folder-refs-v1",
    "description": "Scriptorium: links and folders whose folder row was deleted from under them are filed again by path (#1110)"
  },
  {
    "id": "add-annotation-participant-id-v1",
    "description": "Scriptorium: annotations record the seat that wrote them, and are keyed by it (#1017)"
  },
  {
    "id": "close-held-markdown-by-frontmatter-v1",
    "description": "Scriptorium: Markdown files kept in the database are closed to characters as their frontmatter asks"
  },
  {
    "id": "close-other-text-by-frontmatter-v1",
    "description": "Scriptorium: text files that are not Markdown are closed to characters where their own frontmatter says so"
  },
  {
    "id": "add-created-at-indexes-v1",
    "description": "Main database: the createdAt indexes that only a used table had"
  },
  {
    "id": "date-imported-chat-seats-v1",
    "description": "Main database: chats imported before 5.1 are dated by their own lines"
  },
  {
    "id": "add-drew-on-closed-file-field-v1",
    "description": "chat_messages.drewOnClosedFile (lines written after a file closed to embedding was read)"
  }
];
