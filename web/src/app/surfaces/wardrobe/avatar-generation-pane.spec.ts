import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { AvatarGenerationPane } from './avatar-generation-pane';
import { WORN, button, field, person, wardrobeFetch } from './wardrobe-fixtures';

// Mirrors `__tests__/unit/components/wardrobe/avatar-generation-pane.*.test.tsx`.

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AvatarGenerationPane],
  template: `<qt-avatar-generation-pane characterId="c1" characterName="Cosima" [chatId]="chat()" [slots]="slots" />`,
})
class Host {
  readonly chat = signal<string | null>(null);
  protected readonly slots = WORN;
}

const PREVIEW = 'POST /api/v1/wardrobe?action=preview-avatar';
const QUEUE = 'POST /api/v1/chats/chat1?action=regenerate-avatar';
const toasts = { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() };
let server: ReturnType<typeof wardrobeFetch>;
let queryClient: QueryClient;
let fixture: ComponentFixture<Host>;
let element: HTMLElement;
const { click, choose } = person(() => fixture);

async function show(answers: Record<string, unknown> = {}, chat: string | null = null) {
  server = wardrobeFetch({
    'GET /api/v1/image-profiles': {
      profiles: [
        { id: 'a', name: 'Plain', provider: 'OPENAI', modelName: 'm' },
        { id: 'b', name: 'Fancy', provider: 'FAL', modelName: 'n', isDefault: true },
      ],
    },
    [PREVIEW]: { fileId: 'f1', url: '/api/v1/files/f1' },
    [QUEUE]: { queued: true },
    ...answers,
  });
  vi.stubGlobal('fetch', server.fetchImpl);
  queryClient = createTestQueryClient();
  configureQueryTestBed(queryClient, [{ provide: ToastService, useValue: toasts }]);
  ({ fixture, element } = mount(Host));
  fixture.componentInstance.chat.set(chat);
  await settle(fixture);
  await settle(fixture);
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the portrait pane', () => {
  it('out of a chat, draws a portrait to look at, which is kept', async () => {
    await show();
    expect(element.textContent).toContain(
      "Generates a portrait and keeps it in Cosima's photos. To make it the avatar, choose it from the avatar menu's Choose from photos.",
    );
    const model = field<HTMLSelectElement>('Image model', element);
    expect(model.selectedOptions[0].textContent).toBe('Fancy (default) — FAL/n');
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await click(button('Preview', element));
    await vi.waitFor(() => expect(element.querySelector('img[alt="Preview of Cosima"]')).toBeTruthy());
    expect(server.writes()[0].body).toEqual({ characterId: 'c1', equippedSlots: WORN, imageProfileId: 'b' });
    expect(invalidate.mock.calls.map(([filters]) => filters!.queryKey)).toEqual([
      queryKeys.characters.photos('c1'),
      queryKeys.characters.avatarRolls('c1'),
    ]);
    const close = button('Close preview', element);
    expect(close.title).toBe('Close preview (the portrait stays in their photos)');
    await click(close);
    expect(element.querySelector('img')).toBeNull();
    await choose(model, 'a');
    await click(button('Preview', element));
    expect(server.writes()[1].body).toMatchObject({ imageProfileId: 'a' });
  });

  it('in a chat, queues a new avatar and shows none', async () => {
    await show({}, 'chat1');
    expect(element.textContent).toContain("Replaces this chat's avatar with the staged outfit.");
    await click(button('Generate avatar', element));
    await vi.waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith('Avatar generation queued — the new portrait will appear shortly.'),
    );
    expect(element.querySelector('img')).toBeNull();
  });

  it('keeps one error for an action, taken down by its next success (#651)', async () => {
    for (const [route, name, chat] of [
      [PREVIEW, 'Preview', null],
      [QUEUE, 'Generate avatar', 'chat1'],
    ] as const) {
      let failing = true;
      await show({ [route]: () => (failing ? jsonResponse({ error: 'No paint' }, 500) : { queued: true, fileId: 'f', url: '/f' }) }, chat);
      for (const times of [1, 2]) {
        await click(button(name, element));
        await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(times));
        await settle(fixture);
      }
      const ids = toasts.error.mock.calls.map(([, options]) => (options as { id: string }).id);
      expect(ids[0]).toBeTruthy();
      expect(ids[1]).toBe(ids[0]);
      failing = false;
      await click(button(name, element));
      await vi.waitFor(() => expect(toasts.dismiss).toHaveBeenCalledWith(ids[0]));
      clearBody();
      vi.clearAllMocks();
    }
  });

  it('can draw nothing without an image profile', async () => {
    await show({ 'GET /api/v1/image-profiles': { profiles: [] } });
    expect(element.textContent).toContain('No image profiles configured');
    expect(button('Preview', element).disabled).toBe(true);
  });
});
