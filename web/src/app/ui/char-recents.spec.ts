import { TestBed } from '@angular/core/testing';

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji';
import { RECENTS_LIMIT } from '@/lib/char-insert/recents';
import type { CharProfile } from '@/lib/char-insert/types';

import { clearBody } from '../testing/dom';
import { CharRecents } from './char-recents';

const KEY = EMOJI_PROFILE.recentsStorageKey;
/** A second dataset with its own key, as the Unicode profile has. */
const OTHER = { ...EMOJI_PROFILE, recentsStorageKey: 'qt.test.other.recents' } as CharProfile;

describe('CharRecents', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    clearBody();
    vi.restoreAllMocks();
  });

  it("keeps the list under the profile's key, the key React uses", () => {
    expect(KEY).toBe('quilltap.emoji.recents.v1');
    const recents = TestBed.inject(CharRecents);
    expect(recents.record(EMOJI_PROFILE, '😄')).toEqual(['😄']);
    TestBed.tick();
    // The stored text is the JSON array React writes.
    expect(window.localStorage.getItem(KEY)).toBe('["😄"]');
  });

  it('starts from what is stored, as React left it', () => {
    window.localStorage.setItem(KEY, JSON.stringify(['👍', '😄']));
    const recents = TestBed.inject(CharRecents);
    expect(recents.read(EMOJI_PROFILE)()).toEqual(['👍', '😄']);

    expect(recents.record(EMOJI_PROFILE, '😄')).toEqual(['😄', '👍']);
    expect(recents.read(EMOJI_PROFILE)()).toEqual(['😄', '👍']);
    TestBed.tick();
    expect(window.localStorage.getItem(KEY)).toBe('["😄","👍"]');
  });

  it('reads junk as an empty list', () => {
    window.localStorage.setItem(KEY, '{"not":"a list"');
    expect(TestBed.inject(CharRecents).read(EMOJI_PROFILE)()).toEqual([]);
  });

  it('caps the list', () => {
    const recents = TestBed.inject(CharRecents);
    let list: string[] = [];
    for (let at = 0; at < RECENTS_LIMIT + 5; at++) list = recents.record(EMOJI_PROFILE, `c${at}`);
    expect(list).toHaveLength(RECENTS_LIMIT);
    expect(list[0]).toBe(`c${RECENTS_LIMIT + 4}`);
  });

  it('keeps one list per dataset', () => {
    const recents = TestBed.inject(CharRecents);
    recents.record(EMOJI_PROFILE, '😄');
    recents.record(OTHER, '→');
    expect(recents.read(EMOJI_PROFILE)()).toEqual(['😄']);
    expect(recents.read(OTHER)()).toEqual(['→']);
    TestBed.tick();
    expect(window.localStorage.getItem(OTHER.recentsStorageKey)).toBe('["→"]');
  });

  it('follows a pick made in another tab', () => {
    const recents = TestBed.inject(CharRecents);
    const list = recents.read(EMOJI_PROFILE);
    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: '["🏮"]' }));
    expect(list()).toEqual(['🏮']);
  });

  it('never throws when storage is blocked: the pick still happened', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const recents = TestBed.inject(CharRecents);
    expect(recents.record(EMOJI_PROFILE, '😄')).toEqual(['😄']);
    expect(() => TestBed.tick()).not.toThrow();
    expect(warn).toHaveBeenCalled();
  });
});
