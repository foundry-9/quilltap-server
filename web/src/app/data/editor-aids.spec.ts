import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configureQueryTestBed, createTestQueryClient, inContext, routedFetch } from '../testing/query-harness';
import { injectCharAids, injectDocReferences, injectSmartTypography, injectTextReplacements } from './editor-aids';

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

function aids(settings: object) {
  const search = (q: string) => `GET /api/v1/mount-points?action=search-files&q=${q}&limit=8`;
  const { fetchImpl, requests } = routedFetch({
    'GET /api/v1/settings/chat': settings,
    'GET /api/v1/settings/text-replacements': { rules: [{ id: '1', fromText: 'teh', toText: 'the', caseSensitive: false, enabled: true }] },
    [search('pea')]: { results: [{ path: 'pears.md' }] },
    [search('pear%20%26')]: { results: [] },
  });
  vi.stubGlobal('fetch', fetchImpl);
  configureQueryTestBed(createTestQueryClient());
  return inContext(() => ({
    requests,
    chars: injectCharAids(),
    typography: injectSmartTypography(),
    replacements: injectTextReplacements(),
    documents: injectDocReferences(),
  }));
}

describe('the typing aids', () => {
  it('are on until the settings say otherwise', async () => {
    const { chars, typography, replacements, documents } = aids({});
    expect([chars.emoji(), chars.unicode(), typography()]).toEqual([true, true, { dashes: true, ellipsis: true }]);
    expect(replacements()).not.toBeNull();
    expect(documents()).not.toBeNull();
  });

  it('follow the settings once they are read', async () => {
    const { chars, typography, replacements, documents } = aids({
      composerEmoji: false,
      composerUnicode: false,
      composerDocReferences: false,
      textReplacementsEnabled: false,
      smartTypographySettings: { dashes: false, ellipsis: true },
    });
    await vi.waitFor(() => expect(chars.emoji()).toBe(false));
    expect(chars.unicode()).toBe(false);
    expect(typography()).toEqual({ dashes: false, ellipsis: true });
    expect(replacements()).toBeNull();
    expect(documents()).toBeNull();
  });

  it('ask for documents only for a term, and answer nothing for none', async () => {
    const { documents, requests } = aids({});
    const source = documents()!;
    const asked = () => requests.filter((request) => request.url.includes('search-files')).map((request) => request.url);
    source.search('', 8);
    TestBed.tick();
    expect(source.results()).toBeUndefined();
    expect(asked()).toEqual([]);
    source.search('pea', 8);
    await vi.waitFor(() => expect(source.results()).toEqual([{ path: 'pears.md' }]));
    source.search('pear &', 8);
    await vi.waitFor(() => expect(asked()).toHaveLength(2));
    source.search('', 8);
    expect(source.results()).toBeUndefined();
  });
});
