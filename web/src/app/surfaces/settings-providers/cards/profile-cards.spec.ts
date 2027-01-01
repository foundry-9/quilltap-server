import type { Type } from '@angular/core';

import type { RouteAnswer } from '../../../testing/query-harness';
import { clearBody } from '../../../testing/dom';
import { button, hasButton, mountSettings } from '../../settings/spec-harness';
import { EDITOR_ROUTES, choose, dialog, maybeField, sent, toasts, words } from '../spec-kit';
import { ConnectionProfilesCard } from './connection-profiles-card';
import { EmbeddingProfilesCard } from './embedding-profiles-card';
import { ImageProfilesCard } from './image-profiles-card';

const refuse = (error: string) => () => new Response(JSON.stringify({ error }), { status: 500 });
const base = { provider: 'ANTHROPIC', modelName: 'claude-haiku-5-5', apiKeyId: 'key-anthropic', apiKey: { id: 'key-anthropic', label: 'Anthropic key' }, isDefault: false, parameters: {}, sortIndex: 0 };

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(component: Type<unknown>, selector: string, address: string, profiles: object[], routes: Record<string, RouteAnswer> = {}) {
  const bed = await mountSettings(component, {
    routes: { ...EDITOR_ROUTES, 'POST /api/v1/api-keys?action=auto-associate': { associations: [] }, [`GET ${address}`]: { profiles }, ...routes },
  });
  await bed.until(() => expect(words(bed.element)).toMatch(/Profiles/));
  await bed.until(() => expect(words(bed.element)).not.toMatch(/Loading/));
  const cards = () => [...bed.element.querySelectorAll<HTMLElement>(selector)];
  const card = (name: string) => cards().find((one) => one.textContent?.includes(name))!;
  const reads = () => bed.requests.filter((one) => one.method === 'GET' && one.url === address).length;
  return { ...bed, cards, card, reads };
}

describe('qt-connection-profiles-card', () => {
  const ADDRESS = '/api/v1/connection-profiles';
  const render = (profiles: object[], routes?: Record<string, RouteAnswer>) => open(ConnectionProfilesCard, 'qt-connection-profile-card', ADDRESS, profiles, routes);

  it('keeps the operator’s order, and files a leading "The" under its next word where there is none', async () => {
    const { cards } = await render([
      { ...base, id: 'a', name: 'Zephyr' }, { ...base, id: 'b', name: 'The Brass Lantern' }, { ...base, id: 'c', name: 'Aether' }, { ...base, id: 'd', name: 'Abacus', sortIndex: 1 },
    ]);
    expect(cards().map((one) => /Zephyr|The Brass Lantern|Aether|Abacus/.exec(one.textContent ?? '')?.[0])).toEqual(['Aether', 'The Brass Lantern', 'Zephyr', 'Abacus']);
  });

  it('says what each profile is, what it has spent and what it lacks', async () => {
    const { card, until } = await render(
      [
        {
          ...base, id: 'a', name: 'Daily', isDefault: true, isDangerousCompatible: true, allowToolUse: false, supportsImageUpload: true, baseUrl: 'http://box.test',
          parameters: { temperature: 0.4, max_tokens: 2048 }, tags: [{ tagId: 't1', tag: { id: 't1', name: 'Household' } }],
        },
        { ...base, id: 'b', name: 'Errands', apiKey: null, isCheap: true },
        { ...base, id: 'c', name: 'Cellar', provider: 'OLLAMA', apiKey: null, isCheap: true },
      ],
      { 'GET /api/v1/settings/chat': { cheapLLMSettings: { defaultCheapProfileId: 'b' } } },
    );
    await until(() => expect(words(card('Errands'))).toContain('Default Cheap'));
    const daily = words(card('Daily'));
    for (const said of ['ANTHROPIC • claude-haiku-5-5', 'Default', 'Uncensored', 'No Tools', 'API Key: Anthropic key', 'Base URL: http://box.test', 'Temperature: 0.4 • Max Tokens: 2048 • Top P: provider default', 'Household']) {
      expect(daily).toContain(said);
    }
    expect(words(card('Errands'))).toMatch(/No API Key/);
    // Ollama needs no key, so lacks none.
    await until(() => expect(words(card('Cellar'))).not.toMatch(/No API Key/));
    expect(words(card('Cellar'))).toContain('Cheap');
  });

  it('warns where there are no keys at all, and offers a first profile', async () => {
    const { until } = await render([], { 'GET /api/v1/api-keys': { apiKeys: [] } });
    await until(() => expect(words()).toContain('No API keys found'));
    expect(hasButton('Reset Sort Order')).toBe(false);
    button('Create Profile').click();
    await until(() => expect(words(dialog())).toContain('Create Connection Profile'));
  });

  it('saves a new order from the keyboard, and resets it', async () => {
    const { until, requests, element } = await render(
      [{ ...base, id: 'a', name: 'Aether' }, { ...base, id: 'b', name: 'Brass' }],
      { 'POST /api/v1/connection-profiles?action=reorder': { success: true }, 'POST /api/v1/connection-profiles?action=reset-sort': { success: true } },
    );
    element.querySelectorAll<HTMLElement>('qt-sortable-list .relative').forEach((item, index) => (item.getBoundingClientRect = () => new DOMRect(0, index * 50, 100, 40)));
    const press = async (code: string, target: EventTarget) => {
      target.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve));
    };
    await press('Space', element.querySelector('[aria-label="Drag to reorder"]')!);
    await press('ArrowDown', document);
    await press('Space', document);
    await until(() =>
      expect(sent(requests, 'POST /api/v1/connection-profiles?action=reorder')).toEqual([{ order: [{ id: 'b', sortIndex: 0 }, { id: 'a', sortIndex: 1 }] }]),
    );
    button('Reset Sort Order').click();
    await until(() => expect(sent(requests, 'POST /api/v1/connection-profiles?action=reset-sort')).toEqual([{}]));
  });

  it('deletes once confirmed, and says why when it cannot', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { until, requests, card, reads } = await render([{ ...base, id: 'a', name: 'Aether' }, { ...base, id: 'b', name: 'Brass' }], {
      'DELETE /api/v1/connection-profiles/a': { success: true },
      'DELETE /api/v1/connection-profiles/b': refuse('A chat is using it'),
    });
    button('Delete', card('Aether')).click();
    await until(() => expect(words(card('Aether'))).toContain('Delete this profile?'));
    expect(requests.some((one) => one.method === 'DELETE')).toBe(false);
    const before = reads();
    button('Delete profile', card('Aether')).click();
    await until(() => expect(reads()).toBe(before + 1));
    button('Delete', card('Brass')).click();
    await until(() => button('Delete profile', card('Brass')));
    button('Delete profile', card('Brass')).click();
    await until(() => expect(toasts()).toEqual([{ type: 'error', message: 'A chat is using it' }]));
  });

  it('auto-configures a stored profile, and says when its tools moved to Simple JSON', async () => {
    const { until, card } = await render([{ ...base, id: 'a', name: 'Aether' }, { ...base, id: 'b', name: 'Brass' }], {
      'POST /api/v1/connection-profiles/a?action=auto-configure': { autoConfigureResult: { pseudoToolMode: 'simple-json' } },
      'POST /api/v1/connection-profiles/b?action=auto-configure': refuse('No oracle is appointed'),
    });
    button('Auto-Configure', card('Aether')).click();
    await until(() => expect(toasts()[0]?.message).toContain('this route has no native tool calling'));
    button('Auto-Configure', card('Brass')).click();
    await until(() => expect(toasts()[1]).toEqual({ type: 'error', message: 'No oracle is appointed' }));
  });

  it('says which settings Auto-Configure left as they were', async () => {
    const { until, card } = await render([{ ...base, id: 'a', name: 'Aether' }], {
      'POST /api/v1/connection-profiles/a?action=auto-configure': {
        autoConfigureResult: { pseudoToolMode: null },
        keptSettings: ['temperature', 'isDangerousCompatible'],
      },
    });
    button('Auto-Configure', card('Aether')).click();
    await until(() => expect(toasts()).toHaveLength(1));
    expect(toasts()).toEqual([
      { type: 'success', message: 'Profile auto-configured successfully. Left exactly as found: Temperature, Uncensored.' },
    ]);
  });

  it('opens a profile in the shared editor', async () => {
    const { until, card } = await render([{ ...base, id: 'a', name: 'Aether' }]);
    button('Edit', card('Aether')).click();
    await until(() => expect(words(dialog())).toContain('Edit Connection Profile'));
    choose('Transport *', 'courier');
    await until(() => expect(maybeField('Provider *')).toBeNull());
  });

  it('shows a failed read with Retry', async () => {
    const { until, reads } = await render([], { 'GET /api/v1/connection-profiles': refuse('The ledger is out') });
    expect(words()).toContain('The ledger is out');
    const before = reads();
    button('Retry').click();
    await until(() => expect(reads()).toBeGreaterThan(before));
  });
});

describe('qt-image-profiles-card', () => {
  const ADDRESS = '/api/v1/image-profiles';
  const row = (id: string, provider: string, more: object = {}) => ({ id, name: `Profile ${id}`, provider, modelName: 'm-1', isDefault: false, parameters: {}, apiKey: null, ...more });
  const render = (profiles: object[], routes?: Record<string, RouteAnswer>) => open(ImageProfilesCard, 'qt-image-profile-card', ADDRESS, profiles, routes);

  it('warns of a missing key only where the provider needs one, or is not known', async () => {
    const { card, until } = await render([row('needs', 'ACME_PAINT'), row('free', 'EASEL'), row('gone', 'GONE_PAINT')]);
    await until(() => expect(words(card('Profile free'))).not.toMatch(/No API Key/));
    expect(words(card('Profile needs'))).toMatch(/No API Key/);
    expect(words(card('Profile gone'))).toMatch(/No API Key/);
  });

  it('lists the model, the key and what is stored for it, and deletes once confirmed', async () => {
    const { card, until, requests } = await render(
      [row('one', 'ACME_PAINT', { isDefault: true, isDangerousCompatible: true, apiKey: { id: 'key-acme', label: 'Acme key' }, parameters: { aspectRatio: '16:9', loras: [{ source: 'a/b' }] } })],
      { 'DELETE /api/v1/image-profiles/one': { success: true } },
    );
    const said = words(card('Profile one'));
    for (const text of ['Default', 'Uncensored', 'm-1', 'Acme key', 'aspectRatio: 16:9', 'loras: [{"source":"a/b"}]']) expect(said).toContain(text);
    button('Delete', card('Profile one')).click();
    await until(() => button('Delete profile'));
    button('Delete profile').click();
    await until(() => expect(requests.filter((one) => one.method === 'DELETE').map((one) => one.url)).toEqual(['/api/v1/image-profiles/one']));
  });

  it('offers a first profile', async () => {
    const { until } = await render([]);
    expect(words()).toContain('No image profiles yet');
    button('Create First Profile').click();
    await until(() => expect(words(dialog())).toContain('Create Image Profile'));
  });
});

describe('qt-embedding-profiles-card', () => {
  const ADDRESS = '/api/v1/embedding-profiles';
  const row = (id: string, more: object = {}) => ({ id, name: `Profile ${id}`, provider: 'VECTORY', modelName: 'vec-large', dimensions: 1024, isDefault: false, apiKey: { id: 'key-vectory', label: 'Vectory key' }, ...more });
  const render = (profiles: object[], routes?: Record<string, RouteAnswer>) => open(EmbeddingProfilesCard, 'qt-embedding-profile-card', ADDRESS, profiles, routes);
  const REINDEX = 'POST /api/v1/embedding-profiles/one?action=reindex';

  it('says how wide its vectors are and how far it has got', async () => {
    const { card, until } = await render([
      row('one', { truncateToDimensions: 256, embeddingStats: { total: 9, embedded: 6, pending: 2, failed: 1 } }),
      row('two', { apiKey: null }),
      row('own', { provider: 'BUILTIN', apiKey: null, modelName: 'tfidf-bm25-v1', dimensions: null }),
    ]);
    const said = words(card('Profile one'));
    for (const text of ['vec-large', '1024', '256 (Matryoshka)', 'Vectory key', 'Embedded: 6/9', '(2 pending)', '(1 failed)']) expect(said).toContain(text);
    expect(hasButton('Re-embed Everything')).toBe(false);
    await until(() => expect(words(card('Profile two'))).toMatch(/No API Key/));
    expect(words(card('Profile own'))).toContain('Vocabulary not yet fitted.');
    expect(words(card('Profile own'))).not.toContain('tfidf-bm25-v1');
    expect(words(card('Profile own'))).not.toMatch(/No API Key/);
  });

  it('re-embeds everything at one press, the misfits and the slicing at two', async () => {
    const { until, requests } = await render([row('one', { isDefault: true, truncateToDimensions: 256 })], {
      [REINDEX]: { success: true }, 'POST /api/v1/embedding-profiles/one?action=reapply': { success: true },
    });
    button('Re-embed Everything').click();
    await until(() => expect(words()).toContain('Re-embedding everything — help docs, memories, and conversations.'));
    button('Re-embed Mismatched').click();
    await until(() => expect(hasButton('Confirm: re-embed misfits at 256d')).toBe(true));
    expect(sent(requests, REINDEX)).toHaveLength(1);
    button('Confirm: re-embed misfits at 256d').click();
    await until(() => expect(sent(requests, REINDEX)[1]).toEqual({ scope: 'mismatched-dim' }));
    button('Re-apply (Matryoshka)').click();
    await until(() => button('Confirm: slice to 256d'));
    button('Confirm: slice to 256d').click();
    await until(() => expect(words()).toContain('Matryoshka re-apply queued.'));
    expect([...document.querySelectorAll('a')].filter((one) => one.textContent?.trim() === 'View Tasks Queue')).toHaveLength(3);
    button('Dismiss').click();
    await until(() => expect(words()).not.toContain('Partial re-embedding queued.'));
  });

  it('refits the built-in embedder’s vocabulary, and says why when it cannot', async () => {
    let refused = true;
    const { until } = await render([row('own', { provider: 'BUILTIN', isDefault: true, dimensions: null })], {
      'POST /api/v1/embedding-profiles/own?action=refit': () => (refused ? refuse('Nothing to read')() : { success: true }),
    });
    button('Refit Vocabulary').click();
    await until(() => expect(words()).toContain('Nothing to read'));
    refused = false;
    button('Retry').click();
    await until(() => expect(words()).toContain('Vocabulary refit job queued.'));
    expect(words()).not.toContain('Nothing to read');
  });

  it('Retry beside a failed delete deletes again (#854)', async () => {
    let refused = true;
    const { until, requests, card } = await render([row('one')], {
      'DELETE /api/v1/embedding-profiles/one': () => (refused ? refuse('It is in use')() : { success: true }),
    });
    button('Delete', card('Profile one')).click();
    await until(() => button('Delete profile'));
    button('Delete profile').click();
    await until(() => expect(words()).toContain('It is in use'));
    refused = false;
    button('Retry').click();
    await until(() => expect(requests.filter((one) => one.method === 'DELETE')).toHaveLength(2));
    await until(() => expect(words()).not.toContain('It is in use'));
  });
});
