import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from '../../../data/realtime.service';
import { clearBody, pressKey, pressMouse, settle } from '../../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../../testing/query-harness';
import { button, buttons, mountAurora, text, type } from '../spec-harness';
import { TagDisplay } from './tag-display';
import { TagEditor, type Tag, type TaggedEntity } from './tag-editor';

const QUICK: Tag = { id: 't1', name: 'quick' };
const SLOW: Tag = { id: 't2', name: 'slow-burning' };

const box = () => document.querySelector<HTMLInputElement>('input[aria-label="Add a tag"]')!;

async function show(entityType: TaggedEntity = 'character', routes: Record<string, RouteAnswer> = {}) {
  const base = entityType === 'character' ? '/api/v1/characters/e1' : '/api/v1/connection-profiles/e1';
  const heard: Tag[][] = [];
  const bed = await mountAurora(TagEditor, {
    inputs: { entityType, entityId: 'e1' },
    routes: {
      [`GET ${base}?action=get-tags`]: { tags: [QUICK] },
      [`POST ${base}?action=add-tag`]: { success: true },
      [`POST ${base}?action=remove-tag`]: { success: true },
      'GET /api/v1/tags': { tags: [QUICK, SLOW] },
      'POST /api/v1/tags': ({ body }) => ({ tag: { id: 't3', name: (body as { name: string }).name } }),
      ...routes,
    },
  });
  bed.fixture.componentInstance.tagsChange.subscribe((tags) => heard.push(tags));
  await bed.until(() => expect(text(bed.element)).toContain('quick'));
  const writes = () => bed.requests.filter((r) => r.method === 'POST').map((r) => [r.url, r.body]);
  return { ...bed, heard, writes, base };
}

async function open(bed: Awaited<ReturnType<typeof show>>) {
  button('+ Add Tag').click();
  await bed.until(() => expect(document.activeElement).toBe(box()));
}

describe('qt-tag-editor', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it.each([
    ['character', '/api/v1/characters/e1'],
    ['profile', '/api/v1/connection-profiles/e1'],
  ] as const)('reads and writes a %s’s tags at %s (Bug 74)', async (entityType, base) => {
    const bed = await show(entityType);
    expect(bed.requests.map((r) => r.url)).toContain(`${base}?action=get-tags`);
    button('Remove quick tag').click();
    await bed.until(() => expect(text(bed.element)).not.toContain('quick'));
    expect(bed.writes()).toEqual([[`${base}?action=remove-tag`, { tagId: 't1' }]]);
    expect(bed.heard.at(-1)).toEqual([]);
  });

  it.each([
    ['character', true],
    ['profile', false],
  ] as const)('after a %s’s tags change, the character lists and page are read again: %s (#874)', async (entityType, expected) => {
    const bed = await show(entityType);
    const keys = [queryKeys.characters.list(), queryKeys.characters.list({ archived: 'include' }), queryKeys.characters.detail('e1')];
    const fresh = () => {
      for (const queryKey of keys) {
        bed.client.setQueryDefaults(queryKey, { gcTime: Infinity });
        bed.client.setQueryData(queryKey, {});
      }
    };
    const stale = () => keys.map((key) => bed.client.getQueryState(key)!.isInvalidated);

    fresh();
    button('Remove quick tag').click();
    await bed.until(() => expect(text(bed.element)).not.toContain('quick'));
    expect(stale()).toEqual(keys.map(() => expected));

    fresh();
    await open(bed);
    type(box(), 'nocturnal');
    await settle(bed.fixture);
    button('Create "nocturnal"').click();
    await bed.until(() => expect(buttons('Remove nocturnal tag')).toHaveLength(1));
    expect(stale()).toEqual(keys.map(() => expected));
  });

  it.each([
    ['character', 2],
    ['profile', 1],
  ] as const)('reads a %s’s tags %i time(s) when another window changes a character (#874)', async (entityType, reads) => {
    const onTopic = vi.spyOn(RealtimeService.prototype, 'onTopic').mockImplementation(() => undefined);
    const bed = await show(entityType);
    const [topic, onChange, id] = onTopic.mock.calls[0];
    onTopic.mockRestore();
    expect([topic, id?.()]).toEqual(['characters', entityType === 'character' ? 'e1' : null]);
    onChange();
    await settle(bed.fixture);
    await bed.until(() => expect(bed.requests.filter((r) => r.url === `${bed.base}?action=get-tags`)).toHaveLength(reads));
  });

  it('shows a new tag once, though the tags were read again before the answer to adding it came (#874)', async () => {
    const key = queryKeys.tags.ofEntity('/api/v1/characters/e1');
    const both = { tags: [QUICK, { id: 't3', name: 'nocturnal' }] };
    const bed = await show('character', {
      // A `characters` hint can overtake the answer, and what it has read holds the tag.
      'POST /api/v1/characters/e1?action=add-tag': () => {
        bed.client.setQueryData(key, both);
        return { success: true };
      },
    });
    await open(bed);
    type(box(), 'nocturnal');
    await settle(bed.fixture);
    button('Create "nocturnal"').click();
    await bed.until(() => expect(document.querySelector('input[aria-label="Add a tag"]')).toBeNull());
    expect(bed.client.getQueryData(key)).toEqual(both);
    expect(buttons('Remove nocturnal tag')).toHaveLength(1);
  });

  it('suggests the tags not worn yet, and Enter takes the first', async () => {
    const bed = await show();
    await open(bed);
    await bed.until(() => expect(buttons('slow-burning')).toHaveLength(1));
    expect(buttons('quick')).toHaveLength(0);
    type(box(), 'SLOW');
    await settle(bed.fixture);
    pressKey('Enter', box());
    await bed.until(() => expect(button('+ Add Tag')).toBeTruthy());
    expect(bed.writes()).toEqual([
      ['/api/v1/tags', { name: 'slow-burning' }],
      [`${bed.base}?action=add-tag`, { tagId: 't3' }],
    ]);
    expect(bed.heard.at(-1)!.map((tag) => tag.name)).toEqual(['quick', 'slow-burning']);
  });

  it('offers to make a tag nobody has', async () => {
    const bed = await show();
    await open(bed);
    type(box(), ' nocturnal ');
    await settle(bed.fixture);
    button('Create "nocturnal"').click();
    await bed.until(() => expect(text(bed.element)).toContain('nocturnal'));
    expect(bed.writes()[0]).toEqual(['/api/v1/tags', { name: 'nocturnal' }]);
  });

  it('puts the suggestions away on a press outside, and the field on Escape', async () => {
    const bed = await show();
    await open(bed);
    await bed.until(() => expect(buttons('slow-burning')).toHaveLength(1));
    pressMouse(document.body);
    await settle(bed.fixture);
    expect(buttons('slow-burning')).toHaveLength(0);
    pressKey('Escape', box());
    await settle(bed.fixture);
    expect(box()).toBeNull();
  });

  it('keeps what was typed and says so when the tag cannot be added', async () => {
    const bed = await show('character', { 'POST /api/v1/tags': jsonResponse({ error: 'No' }, 500) });
    await open(bed);
    type(box(), 'nocturnal');
    await settle(bed.fixture);
    pressKey('Enter', box());
    await bed.until(() => expect(bed.toasts()).toEqual(['Failed to add tag. Please try again.']));
    expect(box().value).toBe('nocturnal');
    expect(box().disabled).toBe(false);
  });
});

describe('qt-tag-display', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('draws one badge a tag, and nothing for none', async () => {
    const { element, fixture } = await mountAurora(TagDisplay, { inputs: { tags: [QUICK, SLOW], size: 'sm' } });
    expect([...element.querySelectorAll('.qt-tag-badge.qt-tag-badge-sm')].map(text)).toEqual(['quick', 'slow-burning']);
    fixture.componentRef.setInput('tags', []);
    await settle(fixture);
    expect(element.querySelector('div')).toBeNull();
  });
});
