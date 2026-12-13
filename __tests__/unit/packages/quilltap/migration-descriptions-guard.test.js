/**
 * `quilltap migrations` prints each migration's description, which
 * scripts/build-cli-migrations.mjs takes from the `//` comment above the
 * migration's import in migrations/scripts/index.ts. A migration imported with
 * no comment above it gets its bare id as its description, and the CLI list
 * shows the id twice.
 *
 * The 4.18 release walk found copy-file-metadata-beside-links-v1 registered
 * that way. This ratchet freezes the bare ones that shipped before it: a new
 * migration must carry a comment, and a bare one that gains a comment comes
 * out of the list below in the same change.
 */

const path = require('path');

const GENERATED = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap', 'lib', 'migrations.generated.js');

// Bare before 4.18. May only shrink.
const KNOWN_BARE = [
  'add-llm-logs-autonomous-run-id-column-v1',
  'add-answer-confirmation-columns-v2',
  'add-composer-emoji-field-v1',
  'add-composer-unicode-field-v1',
  'add-smart-typography-settings-field-v1',
  'create-help-doc-chunks-table-v1',
  'recompute-chat-last-message-at-v1',
  'collapse-duplicate-folders-v1',
  'add-transcript-version-column-v1',
  'add-file-generation-key-column-v1',
  'collapse-duplicate-avatar-rolls-v1',
  'clear-scenario-seeded-chat-summaries-v1',
  'recompress-oversized-mount-blobs-v1',
  'compress-llm-log-payloads-v1',
  'compress-conversation-chunk-content-v1',
  'create-chat-message-fts-v1',
  'compress-chat-message-text-v1',
  'add-chat-concierge-mode-v1',
  'drop-chat-concierge-override-v1',
  'add-chat-informs-permanent-v1',
  'seed-wardrobe-wear-stats-v1',
  'rezone-legacy-memory-occurred-at-v1',
  'retire-memory-vector-entries-v1',
  'drop-inter-character-memory-jobs-v1',
  'add-tfidf-text-shape-version-v1',
  'add-chat-wardrobe-history-table-v1',
  'add-chat-wardrobe-history-tool-name-v1',
  'seed-chat-wardrobe-history-v1',
  'add-chat-equipped-inventory-v1',
  'add-character-inventory-flag-v1',
  'add-terminal-session-geometry-v1',
  'add-memory-keystone-v1',
  'add-storyteller-mode-v1',
  'add-llm-logs-storyteller-round-id-column-v1',
  'strip-anthropic-sampling-parameters-v1',
  'add-chat-avatar-timeline-table-v1',
  'add-chat-opening-state-v1',
  'rekey-built-in-roleplay-templates-v1',
  'backfill-dead-job-completed-at-v1',
  'symmetrize-memory-links-v1',
  'add-calliope-theme-draft-field-v1',
  'add-character-memory-edit-flag-v1',
  'split-profile-usage-counters-v1',
  'add-chat-disguise-timeline-table-v1',
  'add-held-mail-table-v1',
  'add-chat-web-search-provider-v1',
  'reset-default-multi-character-prefill-v1',
  'drop-chat-show-system-events-override-v1',
  'drop-users-auth-columns-v1',
  'add-profile-unique-name-indexes-v1',
];

function isBare(migration) {
  return !migration.description || migration.description.trim() === migration.id;
}

describe('CLI migration descriptions', () => {
  const migrations = require(GENERATED);

  test('the generated list is not empty', () => {
    expect(migrations.length).toBeGreaterThan(250);
  });

  test('no migration outside the frozen list is described by its bare id', () => {
    const known = new Set(KNOWN_BARE);
    const newBare = migrations.filter((m) => isBare(m) && !known.has(m.id)).map((m) => m.id);
    expect(newBare).toEqual([]);
  });

  test('every id in the frozen list is still bare (the list only shrinks)', () => {
    const bare = new Set(migrations.filter(isBare).map((m) => m.id));
    const nowDescribed = KNOWN_BARE.filter((id) => !bare.has(id));
    expect(nowDescribed).toEqual([]);
  });

  test('the migration the 4.18 walk found carries its description', () => {
    const entry = migrations.find((m) => m.id === 'copy-file-metadata-beside-links-v1');
    expect(entry).toBeDefined();
    expect(isBare(entry)).toBe(false);
  });

  test('the guard catches a bare entry', () => {
    expect(isBare({ id: 'example-v1', description: 'example-v1' })).toBe(true);
    expect(isBare({ id: 'example-v1', description: '' })).toBe(true);
    expect(isBare({ id: 'example-v1', description: 'Example: add a column' })).toBe(false);
  });
});
