import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';
import { QueryClient as CoreQueryClient } from '@tanstack/query-core';

import { makeQueryClient } from '@/lib/query/query-client';

import { provideQueryClient } from './query-client';

describe('provideQueryClient', () => {
  it('provides one client, built by the factory both UIs share', () => {
    TestBed.configureTestingModule({ providers: [provideQueryClient()] });
    const client = TestBed.inject(QueryClient);

    expect(client).toBeInstanceOf(CoreQueryClient);
    expect(TestBed.inject(QueryClient)).toBe(client);
    expect(client.getDefaultOptions()).toEqual(makeQueryClient().getDefaultOptions());
  });

  it('keeps the defaults the React app runs on', () => {
    expect(makeQueryClient().getDefaultOptions().queries).toEqual({
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: 1,
    });
  });
});
