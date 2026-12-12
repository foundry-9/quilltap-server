/**
 * Unit tests for the avatar configuration cache.
 *
 * The key is the whole feature: get it wrong in either direction and you
 * either redraw a portrait that already exists, or hand a character someone
 * else's face. The lookup's job is narrower — never return something the
 * caller cannot actually render.
 */

import {
  deriveAvatarCacheKey,
  deriveLegacyAvatarCacheKey,
  lookupCachedAvatar,
} from '../avatar-cache';

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const PROMPT = 'Solo portrait of a single woman: Friday. Character portrait, detailed.';

/** A roll's link meta, as `docMountLinkMeta.findByGenerationKey` answers it. */
function metaRow(overrides: Record<string, unknown> = {}) {
  return {
    linkId: 'link-1',
    category: 'IMAGE',
    source: 'GENERATED',
    generationKey: 'K1',
    tags: ['char-1'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/**
 * Repositories holding these metas per key. Every holder's link is live
 * (its bytes held) unless its id is in `goneLinks`.
 */
function reposWith(byKey: Record<string, Array<ReturnType<typeof metaRow>>>, goneLinks: string[] = []) {
  const all = Object.values(byKey).flat();
  return {
    docMountLinkMeta: {
      findByGenerationKey: jest.fn(async (key: string) => byKey[key] ?? []),
      findByLinkIds: jest.fn(async (ids: string[]) =>
        new Map(all.filter(m => ids.includes(m.linkId)).map(m => [m.linkId, m])),
      ),
    },
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async (ids: string[]) =>
        ids
          .filter(id => !goneLinks.includes(id))
          .map(id => ({ id, mountPointId: 'mount-1', relativePath: `images/${id}.webp`, fileName: `${id}.webp`, sha256: 'a'.repeat(64) })),
      ),
    },
  } as never;
}

describe('deriveAvatarCacheKey', () => {
  it('is stable across calls with the same prompt', () => {
    expect(deriveAvatarCacheKey(PROMPT)).toBe(deriveAvatarCacheKey(PROMPT));
  });

  it('changes when the prompt changes', () => {
    expect(deriveAvatarCacheKey(PROMPT)).not.toBe(deriveAvatarCacheKey('a different outfit'));
  });

  it('takes the prompt and nothing else — no profile or model can change it', () => {
    // A portrait the character already has in this outfit is reused whichever
    // image profile the chat uses; only the prompt is a configuration.
    expect(deriveAvatarCacheKey).toHaveLength(1);
    expect(deriveAvatarCacheKey(PROMPT)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('deriveLegacyAvatarCacheKey', () => {
  it('never collides with the current key over the same prompt', () => {
    // The `v` discriminator is what guarantees this.
    expect(deriveLegacyAvatarCacheKey({ modelName: null, prompt: PROMPT })).not.toBe(
      deriveAvatarCacheKey(PROMPT),
    );
  });

  it('treats a null model and a missing model identically', () => {
    expect(deriveLegacyAvatarCacheKey({ modelName: null, prompt: 'p' })).toBe(
      deriveLegacyAvatarCacheKey({ modelName: undefined, prompt: 'p' }),
    );
  });
});

describe('lookupCachedAvatar', () => {
  const keys = 'K1';
  const ALLOW = { allowUncensored: true };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns the link holding the key, with its link and meta', async () => {
    const repos = reposWith({ K1: [metaRow()] });
    const hit = await lookupCachedAvatar(repos, keys, 'char-1', ALLOW);
    expect(hit?.linkId).toBe('link-1');
    expect(hit?.link.id).toBe('link-1');
    expect(hit?.meta.generationKey).toBe('K1');
  });

  it('prefers the newest holder of a key — a reroll, or another painter\'s take, rebinds it', async () => {
    const repos = reposWith({
      K1: [
        metaRow({ linkId: 'older', createdAt: '2026-01-01T00:00:00.000Z' }),
        metaRow({ linkId: 'newer', createdAt: '2026-06-01T00:00:00.000Z' }),
      ],
    });
    const hit = await lookupCachedAvatar(repos, keys, 'char-1', ALLOW);
    expect(hit?.linkId).toBe('newer');
  });

  it('treats a holder whose link is gone as a miss', async () => {
    // Deleting a roll takes its link, and many chats can share one cached
    // link id — this check is what keeps one deletion from wedging all of them.
    const repos = reposWith({ K1: [metaRow()] }, ['link-1']);
    expect(await lookupCachedAvatar(repos, keys, 'char-1', ALLOW)).toBeNull();
  });

  it('skips a holder whose link is gone and returns the next usable one', async () => {
    const repos = reposWith(
      {
        K1: [
          metaRow({ linkId: 'dead', createdAt: '2026-06-01T00:00:00.000Z' }),
          metaRow({ linkId: 'alive', createdAt: '2026-01-01T00:00:00.000Z' }),
        ],
      },
      ['dead'],
    );
    const hit = await lookupCachedAvatar(repos, keys, 'char-1', ALLOW);
    expect(hit?.linkId).toBe('alive');
  });

  it('never hands one character another character\'s face', async () => {
    const repos = reposWith({ K1: [metaRow({ tags: ['someone-else'] })] });
    expect(await lookupCachedAvatar(repos, keys, 'char-1', ALLOW)).toBeNull();
  });

  it('skips a holder with no tags at all', async () => {
    const repos = reposWith({ K1: [metaRow({ tags: [] })] });
    expect(await lookupCachedAvatar(repos, keys, 'char-1', ALLOW)).toBeNull();
  });

  it('returns null rather than throwing when the read fails', async () => {
    // A cache lookup must never be the reason an avatar fails to generate.
    const repos = {
      docMountLinkMeta: {
        findByGenerationKey: jest.fn(async () => {
          throw new Error('database is locked');
        }),
      },
    } as never;
    expect(await lookupCachedAvatar(repos, keys, 'char-1', ALLOW)).toBeNull();
  });

  it('returns null rather than throwing when the link read fails', async () => {
    const repos = {
      docMountLinkMeta: {
        findByGenerationKey: jest.fn(async () => [metaRow()]),
        findByLinkIds: jest.fn(async () => new Map()),
      },
      docMountFileLinks: {
        findByIdsWithContent: jest.fn(async () => {
          throw new Error('database is locked');
        }),
      },
    } as never;
    expect(await lookupCachedAvatar(repos, keys, 'char-1', ALLOW)).toBeNull();
  });

  it('returns null when nothing holds the key', async () => {
    const repos = reposWith({});
    expect(await lookupCachedAvatar(repos, keys, 'char-1', ALLOW)).toBeNull();
  });

  it('skips a portrait an uncensored profile drew when the chat may not use one', async () => {
    // The key is the prompt alone, so a portrait the uncensored desk painted
    // for an Unmoderated chat would otherwise turn up in a Locked one.
    const repos = reposWith({
      K1: [
        metaRow({ linkId: 'routed', createdAt: '2026-06-01T00:00:00.000Z', generationModeration: 'uncensored-routed' }),
        metaRow({ linkId: 'failover', createdAt: '2026-05-01T00:00:00.000Z', generationModeration: 'uncensored-failover' }),
        metaRow({ linkId: 'profile', createdAt: '2026-04-01T00:00:00.000Z', generationModeration: 'uncensored-profile' }),
        metaRow({ linkId: 'clean', createdAt: '2026-01-01T00:00:00.000Z', generationModeration: 'moderated' }),
      ],
    });
    const hit = await lookupCachedAvatar(repos, keys, 'char-1', { allowUncensored: false });
    expect(hit?.linkId).toBe('clean');
  });

  it('misses outright when every holder was drawn uncensored and the chat may not use one', async () => {
    const repos = reposWith({ K1: [metaRow({ generationModeration: 'uncensored-routed' })] });
    expect(await lookupCachedAvatar(repos, keys, 'char-1', { allowUncensored: false })).toBeNull();
  });

  it('keeps an uncensored portrait for a chat that may use one, and an unrecorded one for any chat', async () => {
    const repos = reposWith({ K1: [metaRow({ generationModeration: 'uncensored-routed' })] });
    expect((await lookupCachedAvatar(repos, keys, 'char-1', ALLOW))?.linkId).toBe('link-1');
    const legacy = reposWith({ K1: [metaRow({ generationModeration: null })] });
    expect((await lookupCachedAvatar(legacy, keys, 'char-1', { allowUncensored: false }))?.linkId).toBe('link-1');
  });
});
