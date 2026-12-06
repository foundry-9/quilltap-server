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

jest.mock('@/lib/file-storage/store-blob', () => ({
  mountBlobExists: jest.fn(),
}));

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { mountBlobExists } from '@/lib/file-storage/store-blob';

const mockMountBlobExists = mountBlobExists as jest.MockedFunction<typeof mountBlobExists>;

const PROMPT = 'Solo portrait of a single woman: Friday. Character portrait, detailed.';

function fileRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'file-1',
    tags: ['char-1'],
    storageKey: 'mount-blob:mount-1:blob-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as never;
}

function reposWith(byKey: Record<string, unknown[]>) {
  return {
    files: {
      findByGenerationKey: jest.fn(async (key: string) => byKey[key] ?? []),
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
    mockMountBlobExists.mockResolvedValue(true);
  });

  it('returns the row holding the key', async () => {
    const repos = reposWith({ K1: [fileRow()] });
    const hit = await lookupCachedAvatar(repos, keys, 'char-1', ALLOW);
    expect(hit?.id).toBe('file-1');
  });

  it('prefers the newest holder of a key — a reroll, or another painter\'s take, rebinds it', async () => {
    const repos = reposWith({
      K1: [
        fileRow({ id: 'older', createdAt: '2026-01-01T00:00:00.000Z' }),
        fileRow({ id: 'newer', createdAt: '2026-06-01T00:00:00.000Z' }),
      ],
    });
    const hit = await lookupCachedAvatar(repos, keys, 'char-1', ALLOW);
    expect(hit?.id).toBe('newer');
  });

  it('treats a row whose blob is gone as a miss', async () => {
    // deleteMountBlob drops every link to a blob's file, and many chats can
    // share one cached file — this check is what keeps one deletion from
    // wedging all of them.
    mockMountBlobExists.mockResolvedValue(false);
    const repos = reposWith({ K1: [fileRow()] });
    expect(await lookupCachedAvatar(repos, keys, 'char-1', ALLOW)).toBeNull();
  });

  it('skips a row whose blob is gone and returns the next usable one', async () => {
    mockMountBlobExists.mockImplementation(async (storageKey: string) =>
      storageKey === 'mount-blob:mount-1:good',
    );
    const repos = reposWith({
      K1: [
        fileRow({ id: 'dead', createdAt: '2026-06-01T00:00:00.000Z', storageKey: 'mount-blob:mount-1:gone' }),
        fileRow({ id: 'alive', createdAt: '2026-01-01T00:00:00.000Z', storageKey: 'mount-blob:mount-1:good' }),
      ],
    });
    const hit = await lookupCachedAvatar(repos, keys, 'char-1', ALLOW);
    expect(hit?.id).toBe('alive');
  });

  it('never hands one character another character\'s face', async () => {
    const repos = reposWith({ K1: [fileRow({ tags: ['someone-else'] })] });
    expect(await lookupCachedAvatar(repos, keys, 'char-1', ALLOW)).toBeNull();
  });

  it('skips a row with no storageKey', async () => {
    const repos = reposWith({ K1: [fileRow({ storageKey: null })] });
    expect(await lookupCachedAvatar(repos, keys, 'char-1', ALLOW)).toBeNull();
  });

  it('returns null rather than throwing when the read fails', async () => {
    // A cache lookup must never be the reason an avatar fails to generate.
    const repos = {
      files: {
        findByGenerationKey: jest.fn(async () => {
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
        fileRow({ id: 'routed', createdAt: '2026-06-01T00:00:00.000Z', generationModeration: 'uncensored-routed' }),
        fileRow({ id: 'failover', createdAt: '2026-05-01T00:00:00.000Z', generationModeration: 'uncensored-failover' }),
        fileRow({ id: 'profile', createdAt: '2026-04-01T00:00:00.000Z', generationModeration: 'uncensored-profile' }),
        fileRow({ id: 'clean', createdAt: '2026-01-01T00:00:00.000Z', generationModeration: 'moderated' }),
      ],
    });
    const hit = await lookupCachedAvatar(repos, keys, 'char-1', { allowUncensored: false });
    expect(hit?.id).toBe('clean');
  });

  it('misses outright when every holder was drawn uncensored and the chat may not use one', async () => {
    const repos = reposWith({ K1: [fileRow({ generationModeration: 'uncensored-routed' })] });
    expect(await lookupCachedAvatar(repos, keys, 'char-1', { allowUncensored: false })).toBeNull();
  });

  it('keeps an uncensored portrait for a chat that may use one, and an unrecorded one for any chat', async () => {
    const repos = reposWith({ K1: [fileRow({ generationModeration: 'uncensored-routed' })] });
    expect((await lookupCachedAvatar(repos, keys, 'char-1', ALLOW))?.id).toBe('file-1');
    const legacy = reposWith({ K1: [fileRow({ generationModeration: null })] });
    expect((await lookupCachedAvatar(legacy, keys, 'char-1', { allowUncensored: false }))?.id).toBe('file-1');
  });
});
