import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { configureQueryTestBed, createTestQueryClient, inContext, routedFetch } from '../../testing/query-harness';
import { injectMentionCharacterSource } from './mention-source';

describe('injectMentionCharacterSource', () => {
  afterEach(() => vi.unstubAllGlobals());

  const settle = async () => {
    for (let turn = 0; turn < 3; turn += 1) {
      await Promise.resolve();
      await TestBed.inject(ApplicationRef).whenStable();
    }
  };

  it('asks for the character list only once a trigger is live', async () => {
    const { fetchImpl, requests } = routedFetch({
      'GET /api/v1/characters': { characters: [{ id: 'c-aris', name: 'Aristarchus', title: 'the astronomer' }] },
    });
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(createTestQueryClient());
    const source = inContext(() => injectMentionCharacterSource());
    await settle();

    expect(requests).toHaveLength(0);
    expect(source.characters()).toBeUndefined();
    expect(source.isPending()).toBe(true);
    expect(source.isError()).toBe(false);

    source.setActive(true);
    await settle();

    expect(requests.map((request) => request.url)).toEqual(['/api/v1/characters']);
    expect(source.characters()?.map((character) => character.name)).toEqual(['Aristarchus']);
    expect(source.isPending()).toBe(false);
  });
});
