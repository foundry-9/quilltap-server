/**
 * Unit tests for the cutover-characters-to-vault migration's legacy-row mapper.
 *
 * Focus: the `physicalDescriptions` (array) → `physicalDescription` (singular)
 * reshape — index 0 is preserved, extra entries are discarded with exactly one
 * warning per affected character (the V3-2 acceptance criterion) — and the safe
 * parsing of the legacy JSON columns the vault writer reads.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';

const mockWarn = jest.fn();

jest.mock('../../../../../migrations/lib/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn() },
}));

// The module imports a lot of runtime-only deps (DB utils, vault writer, repo
// factory). Stub them so importing the module under test doesn't drag the world
// in — we only exercise the pure mapper.
jest.mock('../../../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: () => true,
  getSQLiteDatabase: () => ({}),
  sqliteTableExists: () => true,
  getSQLiteTableColumns: () => [],
}));
jest.mock('../../../../../lib/mount-index/character-vault', () => ({ ensureCharacterVault: jest.fn() }));
jest.mock('../../../../../lib/wardrobe/vault-sync', () => ({ projectVaultWardrobe: jest.fn() }));
jest.mock('../../../../../lib/characters/vault/write', () => ({
  writeCharacterVaultManagedFields: jest.fn(),
}));
jest.mock('../../../../../lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('../../../../../lib/mount-index/database-store', () => ({ writeDatabaseDocument: jest.fn() }));

const CTX = { context: 'migration.cutover-characters-to-vault-v1' };

describe('mapLegacyCharacterRow', () => {
  let mapLegacyCharacterRow: typeof import('@/migrations/scripts/cutover-characters-to-vault').mapLegacyCharacterRow;

  beforeEach(async () => {
    jest.clearAllMocks();
    ({ mapLegacyCharacterRow } = await import('@/migrations/scripts/cutover-characters-to-vault'));
  });

  it('preserves a single physicalDescriptions entry without warning', () => {
    const entry = { id: 'p1', name: 'default', fullDescription: 'tall', shortPrompt: 's' };
    const { character, originalPhysicalCount } = mapLegacyCharacterRow(
      { id: 'c1', name: 'Solo', physicalDescriptions: JSON.stringify([entry]) },
      CTX,
    );
    expect(originalPhysicalCount).toBe(1);
    expect((character as any).physicalDescription).toEqual(entry);
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it('keeps index 0 and warns once when multiple entries exist', () => {
    const first = { id: 'p1', name: 'Professional', fullDescription: 'auburn hair' };
    const second = { id: 'p2', name: 'Casual', fullDescription: 'blonde hair' };
    const { character, originalPhysicalCount } = mapLegacyCharacterRow(
      { id: 'rachel', name: 'Rachel', physicalDescriptions: JSON.stringify([first, second]) },
      CTX,
    );
    expect(originalPhysicalCount).toBe(2);
    expect((character as any).physicalDescription).toEqual(first); // index 0 wins
    expect(mockWarn).toHaveBeenCalledTimes(1);
    const [msg, meta] = mockWarn.mock.calls[0] as [string, Record<string, unknown>];
    expect(msg).toMatch(/multiple physicalDescriptions/i);
    expect(meta).toMatchObject({ characterId: 'rachel', characterName: 'Rachel', originalCount: 2 });
  });

  it('maps an empty / missing physicalDescriptions to null with no warning', () => {
    for (const raw of [JSON.stringify([]), '', undefined, null]) {
      mockWarn.mockClear();
      const { character, originalPhysicalCount } = mapLegacyCharacterRow(
        { id: 'c', name: 'Blank', physicalDescriptions: raw },
        CTX,
      );
      expect(originalPhysicalCount).toBe(0);
      expect((character as any).physicalDescription).toBeNull();
      expect(mockWarn).not.toHaveBeenCalled();
    }
  });

  it('parses the legacy JSON array columns the vault writer reads', () => {
    const { character } = mapLegacyCharacterRow(
      {
        id: 'c2',
        name: 'JSONy',
        aliases: JSON.stringify(['Ember', 'Anna']),
        scenarios: JSON.stringify([{ id: 's1', title: 'Default' }]),
        systemPrompts: JSON.stringify([{ id: 'sp1', name: 'Base' }]),
        physicalDescriptions: '[]',
      },
      CTX,
    );
    expect((character as any).aliases).toEqual(['Ember', 'Anna']);
    expect((character as any).scenarios).toEqual([{ id: 's1', title: 'Default' }]);
    expect((character as any).systemPrompts).toEqual([{ id: 'sp1', name: 'Base' }]);
  });

  it('falls back safely on malformed JSON instead of throwing', () => {
    const { character, originalPhysicalCount } = mapLegacyCharacterRow(
      { id: 'c3', name: 'Broken', aliases: '{not json', physicalDescriptions: 'also not json' },
      CTX,
    );
    expect((character as any).aliases).toEqual([]);
    expect((character as any).physicalDescription).toBeNull();
    expect(originalPhysicalCount).toBe(0);
  });

  it('parses an object-shaped pronouns column but leaves a plain string alone', () => {
    const obj = mapLegacyCharacterRow(
      { id: 'c4', name: 'P', pronouns: JSON.stringify({ subjective: 'they' }), physicalDescriptions: '[]' },
      CTX,
    ).character as any;
    expect(obj.pronouns).toEqual({ subjective: 'they' });

    const str = mapLegacyCharacterRow(
      { id: 'c5', name: 'Q', pronouns: 'she/her', physicalDescriptions: '[]' },
      CTX,
    ).character as any;
    expect(str.pronouns).toBe('she/her');
  });
});

/**
 * #715: a character that was reading its properties from its vault
 * (`readPropertiesFromDocumentStore = 1`) has a row frozen at the moment the
 * flag went on. The cutover keeps what the vault holds and fills only the
 * gaps from the row.
 */
describe('vault-authoritative characters (#715)', () => {
  let mod: typeof import('@/migrations/scripts/cutover-characters-to-vault');
  const VAULT_CTX = { characterId: 'c1', mountPointId: 'mp1' };

  beforeEach(async () => {
    jest.clearAllMocks();
    mod = await import('@/migrations/scripts/cutover-characters-to-vault');
  });

  function legacy(row: Record<string, unknown>) {
    return mod.mapLegacyCharacterRow(
      { id: 'c1', name: 'Marisol', physicalDescriptions: '[]', ...row },
      CTX,
    ).character;
  }

  function vault(files: Record<string, string>) {
    return async (path: string) => (path in files ? files[path] : null);
  }

  it('is vault-authoritative only with the flag on and a vault linked', () => {
    expect(mod.isVaultAuthoritative(legacy({ readPropertiesFromDocumentStore: 1, characterDocumentMountPointId: 'mp1' }))).toBe(true);
    expect(mod.isVaultAuthoritative(legacy({ readPropertiesFromDocumentStore: 0, characterDocumentMountPointId: 'mp1' }))).toBe(false);
    expect(mod.isVaultAuthoritative(legacy({ readPropertiesFromDocumentStore: null, characterDocumentMountPointId: 'mp1' }))).toBe(false);
    expect(mod.isVaultAuthoritative(legacy({ readPropertiesFromDocumentStore: 1, characterDocumentMountPointId: null }))).toBe(false);
  });

  it('leaves a present markdown file alone, even when it differs from the row or is empty', async () => {
    const character = legacy({
      readPropertiesFromDocumentStore: 1,
      characterDocumentMountPointId: 'mp1',
      description: 'The text from creation day.',
      personality: 'Stale personality.',
    });
    const writes = await mod.planVaultGapFill(
      character,
      VAULT_CTX,
      vault({
        'description.md': 'Rewritten by the user last week.',
        'personality.md': '',
        'identity.md': 'An identity.',
        'manifesto.md': '',
        'example-dialogues.md': '',
        'properties.json': JSON.stringify({
          pronouns: null, birthday: null, aliases: [], title: null, firstMessage: null,
          talkativeness: 0.5, canChooseOutfit: true, canDrawDiagrams: false,
          diagramStyle: 'clean', kind: 'character',
        }),
      }),
    );
    const paths = writes.map((w) => w.path);
    expect(paths).not.toContain('description.md');
    expect(paths).not.toContain('personality.md');
  });

  it('writes a managed file the vault lacks from the row', async () => {
    const character = legacy({
      readPropertiesFromDocumentStore: 1,
      characterDocumentMountPointId: 'mp1',
      description: 'Only in the row.',
    });
    const writes = await mod.planVaultGapFill(character, VAULT_CTX, vault({ 'identity.md': 'kept' }));
    const description = writes.find((w) => w.path === 'description.md');
    expect(description).toEqual({ path: 'description.md', content: 'Only in the row.', reason: 'missing' });
    expect(writes.find((w) => w.path === 'identity.md')).toBeUndefined();
    expect(writes.find((w) => w.path === 'properties.json')?.reason).toBe('missing');
  });

  it('keeps every key a present properties.json has and adds only the keys it lacks', async () => {
    const character = legacy({
      readPropertiesFromDocumentStore: 1,
      characterDocumentMountPointId: 'mp1',
      title: 'Stale title',
      firstMessage: 'Stale greeting',
      talkativeness: 0.2,
    });
    const existing = JSON.stringify({
      pronouns: null,
      aliases: ['Mari'],
      title: 'Harbourmaster',
      firstMessage: 'The tide is in.',
      talkativeness: 0.8,
    });
    const writes = await mod.planVaultGapFill(character, VAULT_CTX, vault({ 'properties.json': existing }));
    const props = writes.find((w) => w.path === 'properties.json');
    expect(props?.reason).toBe('merged');
    const merged = JSON.parse(props!.content);
    expect(merged.title).toBe('Harbourmaster');
    expect(merged.firstMessage).toBe('The tide is in.');
    expect(merged.talkativeness).toBe(0.8);
    expect(merged.aliases).toEqual(['Mari']);
    // The keys the 4.5 file never held come from the row.
    expect(merged).toHaveProperty('canChooseOutfit');
    expect(merged).toHaveProperty('kind');
  });

  it('writes the row over a properties.json the overlay could not have read', async () => {
    const character = legacy({
      readPropertiesFromDocumentStore: 1,
      characterDocumentMountPointId: 'mp1',
      title: 'From the row',
    });
    const writes = await mod.planVaultGapFill(character, VAULT_CTX, vault({ 'properties.json': '{not json' }));
    const props = writes.find((w) => w.path === 'properties.json');
    expect(props?.reason).toBe('unreadable');
    expect(JSON.parse(props!.content).title).toBe('From the row');
  });

  it('never plans a write under Prompts/ or Scenarios/', async () => {
    const character = legacy({
      readPropertiesFromDocumentStore: 1,
      characterDocumentMountPointId: 'mp1',
      systemPrompts: JSON.stringify([{ id: 'sp1', name: 'Base', content: 'x', isDefault: true }]),
      scenarios: JSON.stringify([{ id: 's1', title: 'Default', content: 'y' }]),
    });
    const writes = await mod.planVaultGapFill(character, VAULT_CTX, vault({}));
    for (const write of writes) {
      expect(write.path).not.toMatch(/^(Prompts|Scenarios)\//);
    }
  });
});
