import { TestBed } from '@angular/core/testing';

import { DEFAULT_TAG_STYLE } from '@/lib/tags/styles';

import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { apiFetchBlob } from './file-download';
import { TagStyles } from './tag-styles';

afterEach(() => vi.unstubAllGlobals());

it('TagStyles answers a tag’s style over the defaults, and the defaults for any other', async () => {
  vi.stubGlobal(
    'fetch',
    routedFetch({
      'GET /api/v1/system/unlock': { state: 'resolved' },
      'GET /api/v1/tags': { tags: [{ id: 'a', visualStyle: { bold: true } }, { id: 'b', visualStyle: null }] },
    }).fetchImpl,
  );
  configureQueryTestBed(createTestQueryClient());
  const styles = TestBed.inject(TagStyles);
  await vi.waitFor(() => {
    TestBed.tick();
    expect(styles.styleFor('a').bold).toBe(true);
  });
  expect(styles.styleFor('a').foregroundColor).toBe(DEFAULT_TAG_STYLE.foregroundColor);
  expect(Object.keys(styles.styles())).toEqual(['a']);
  expect(styles.styleFor('b')).toEqual(DEFAULT_TAG_STYLE);
  expect(styles.styleFor(null)).toEqual(DEFAULT_TAG_STYLE);
});

it('apiFetchBlob gives the bytes, and a refusal with the server’s body', async () => {
  vi.stubGlobal('fetch', async (url: string) => (url === '/good' ? new Response('bytes') : new Response('{"error":"No."}', { status: 403 })));
  expect(await (await apiFetchBlob('/good')).text()).toBe('bytes');
  await expect(apiFetchBlob('/bad')).rejects.toMatchObject({ name: 'ApiFetchError', status: 403, info: { error: 'No.' } });
});
