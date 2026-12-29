import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import {
  configureQueryTestBed,
  createTestQueryClient,
  inContext,
  jsonResponse,
  routedFetch,
  type RecordedRequest,
} from '../testing/query-harness';
import {
  injectChatSettings,
  injectChatSettingsMutation,
  readChatSettings,
  type ChatSettings,
} from './chat-settings';
import { DataFeedback } from './feedback';
import { injectPatchChat } from './patch-chat';

class RecordingFeedback extends DataFeedback {
  readonly said: Array<[kind: 'success' | 'error', message: string]> = [];
  success(message: string) {
    this.said.push(['success', message]);
  }
  error(message: string) {
    this.said.push(['error', message]);
  }
}

const ROW = {
  id: 'settings-1',
  userId: 'user-1',
  avatarDisplayMode: 'ALWAYS',
  avatarDisplayStyle: 'CIRCULAR',
  cheapLLMSettings: {},
  autoDetectRng: false,
  composerSpellcheck: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as unknown as ChatSettings;

describe('the shared writers', () => {
  let queryClient: QueryClient;
  let feedback: RecordingFeedback;

  beforeEach(() => {
    queryClient = createTestQueryClient();
    feedback = new RecordingFeedback();
    configureQueryTestBed(queryClient, [{ provide: DataFeedback, useValue: feedback }]);
  });

  afterEach(() => {
    queryClient.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function settled(assertion: () => void) {
    await vi.waitFor(() => {
      TestBed.tick();
      assertion();
    });
  }

  describe('injectChatSettings', () => {
    it('reads the row once for every reader, and select projects it', async () => {
      const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/settings/chat': ROW });
      vi.stubGlobal('fetch', fetchImpl);

      const whole = inContext(() => injectChatSettings());
      const spellcheck = inContext(() => injectChatSettings((settings) => settings.composerSpellcheck));

      await settled(() => {
        expect(whole.data()).toEqual(ROW);
        expect(spellcheck.data()).toBe(true);
      });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
    });

    it('waits while its gate is shut', async () => {
      const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/settings/chat': ROW });
      vi.stubGlobal('fetch', fetchImpl);
      const open = signal(false);

      const row = inContext(() => injectChatSettings(undefined, () => ({ enabled: open() })));
      TestBed.tick();
      await Promise.resolve();
      expect(requests).toHaveLength(0);

      open.set(true);
      await settled(() => expect(row.data()).toEqual(ROW));
    });
  });

  describe('injectChatSettingsMutation', () => {
    it('shows the patch at once, then writes the server row into the shared cache', async () => {
      queryClient.setQueryData(queryKeys.settings.chat, ROW);
      // A reader (its gate shut, so it asks nothing) keeps the entry in the cache.
      inContext(() => injectChatSettings(undefined, { enabled: false }));
      TestBed.tick();
      const saved = { ...ROW, autoDetectRng: true, updatedAt: '2026-02-02T00:00:00.000Z' };
      let release!: (response: Response) => void;
      const requests: RecordedRequest[] = [];
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
        requests.push({ url, method: init?.method ?? 'GET', body: JSON.parse(String(init?.body)), signal: init?.signal });
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      });
      const onSaved = vi.fn();

      const writer = inContext(() => injectChatSettingsMutation({ onSaved }));
      const pending = writer.save({ autoDetectRng: true });

      // Optimistic: every reader of the key sees it before the server answers.
      await vi.waitFor(() => expect(readChatSettings(queryClient)?.autoDetectRng).toBe(true));
      await settled(() => expect(writer.saving()).toBe(true));
      expect(requests).toEqual([
        expect.objectContaining({ url: '/api/v1/settings/chat', method: 'PUT', body: { autoDetectRng: true } }),
      ]);

      release(jsonResponse(saved));
      expect(await pending).toBe(true);

      expect(readChatSettings(queryClient)).toEqual(saved);
      expect(onSaved).toHaveBeenCalledWith(saved);
      expect(feedback.said).toEqual([]);
      await settled(() => expect(writer.saving()).toBe(false));
    });

    it('sends part of a nested object as it is, and keeps the cached object whole meanwhile (S2.P25, L366)', async () => {
      const conciergeSettings = { enabled: true, autoSwitchAfterRefusals: 7, display: { mode: 'BLUR', showWarningBadges: true }, preScreen: { enabled: true, threshold: 0.4 } };
      queryClient.setQueryData(queryKeys.settings.chat, { ...ROW, conciergeSettings });
      inContext(() => injectChatSettings(undefined, { enabled: false }));
      TestBed.tick();
      let body: unknown;
      let release!: (response: Response) => void;
      vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
        body = JSON.parse(String(init?.body));
        return new Promise<Response>((resolve) => (release = resolve));
      });
      const writer = inContext(() => injectChatSettingsMutation());
      const pending = writer.save(
        { conciergeSettings: { display: { showWarningBadges: false } }, wardrobeImageSettings: { generateFromTools: true } },
        { defaults: { wardrobeImageSettings: { imageProfileId: null, generateFromTools: false } } },
      );
      await vi.waitFor(() => expect(release).toBeDefined());
      expect(body).toEqual({ conciergeSettings: { display: { showWarningBadges: false } }, wardrobeImageSettings: { generateFromTools: true } });
      expect(readChatSettings(queryClient)).toEqual({
        ...ROW,
        conciergeSettings: { ...conciergeSettings, display: { mode: 'BLUR', showWarningBadges: false } },
        // The row held none, so the caller's defaults are beneath.
        wardrobeImageSettings: { imageProfileId: null, generateFromTools: true },
      });
      release(jsonResponse(ROW));
      expect(await pending).toBe(true);
    });

    it('does not let a read begun before the save land over its answer, and reads again (#1064)', async () => {
      queryClient.setQueryData(queryKeys.settings.chat, ROW);
      const saved = { ...ROW, autoDetectRng: true, updatedAt: '2026-02-02T00:00:00.000Z' };
      const later = { ...saved, composerSpellcheck: false };
      const reads: Array<(response: Response) => void> = [];
      let answerSave!: (response: Response) => void;
      vi.stubGlobal('fetch', (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          if (init?.method === 'PUT') answerSave = resolve;
          else reads.push(resolve);
        }),
      );
      inContext(() => injectChatSettings());
      TestBed.tick();
      reads.length = 0;

      const writer = inContext(() => injectChatSettingsMutation());
      const pending = writer.save({ autoDetectRng: true });
      await vi.waitFor(() => expect(answerSave).toBeDefined());
      // A hint arrives while the save is out: the row is read as it was before it.
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings.chat });
      await vi.waitFor(() => expect(reads).toHaveLength(1));

      answerSave(jsonResponse(saved));
      expect(await pending).toBe(true);
      reads[0]!(jsonResponse(ROW));
      await vi.waitFor(() => expect(reads).toHaveLength(2));
      expect(readChatSettings(queryClient)).toEqual(saved);

      // The read the hint asked for is made afresh, so nothing newer is missed.
      reads[1]!(jsonResponse(later));
      await vi.waitFor(() => expect(readChatSettings(queryClient)).toEqual(later));
    });

    it('rolls the row back, re-reads it and reports the server sentence on failure', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      queryClient.setQueryData(queryKeys.settings.chat, ROW);
      const { fetchImpl, requests } = routedFetch({
        'GET /api/v1/settings/chat': ROW,
        'PUT /api/v1/settings/chat': new Response(JSON.stringify({ error: 'Unknown key: autoDetectDice' }), {
          status: 400,
        }),
      });
      vi.stubGlobal('fetch', fetchImpl);
      // A mounted reader, so the invalidation has something to refetch.
      const reader = inContext(() => injectChatSettings());
      TestBed.tick();

      const writer = inContext(() => injectChatSettingsMutation());
      expect(await writer.save({ autoDetectRng: true })).toBe(false);

      expect(readChatSettings(queryClient)?.autoDetectRng).toBe(false);
      expect(feedback.said).toEqual([['error', 'Unknown key: autoDetectDice']]);
      await settled(() => {
        expect(requests.filter((request) => request.method === 'GET').length).toBeGreaterThanOrEqual(1);
        expect(reader.data()).toEqual(ROW);
      });
      await settled(() => expect(writer.error()).not.toBeNull());
    });

    it('uses the caller’s fallback, else the shared one, when the refusal carries no sentence', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.stubGlobal(
        'fetch',
        routedFetch({ 'PUT /api/v1/settings/chat': new Response('nope', { status: 502 }) }).fetchImpl,
      );
      const writer = inContext(() => injectChatSettingsMutation());

      await writer.save({ autoDetectRng: true });
      await writer.save({ autoDetectRng: true }, { failure: 'The dice setting would not take' });

      expect(feedback.said).toEqual([
        ['error', 'The settings could not be saved'],
        ['error', 'The dice setting would not take'],
      ]);
    });
  });

  describe('injectPatchChat', () => {
    it('sends a chat field under `chat`, reports, runs onSaved and refreshes the chat reads', async () => {
      const { fetchImpl, requests } = routedFetch({ 'PUT /api/v1/chats/chat-1': { chat: { id: 'chat-1' } } });
      vi.stubGlobal('fetch', fetchImpl);
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      const onSaved = vi.fn();

      const writer = inContext(() => injectPatchChat('chat-1', { onSaved }));
      const ok = await writer.patch({ title: 'A Wager at the Drones' }, { success: 'Title saved', failure: 'No' });

      expect(ok).toBe(true);
      expect(requests[0]).toEqual(
        expect.objectContaining({ method: 'PUT', body: { chat: { title: 'A Wager at the Drones' } } }),
      );
      expect(feedback.said).toEqual([['success', 'Title saved']]);
      expect(onSaved).toHaveBeenCalledTimes(1);
      expect(invalidate.mock.calls.map((call) => call[0]?.queryKey)).toEqual([
        queryKeys.chats.detail('chat-1'),
        queryKeys.chats.lists,
        queryKeys.chats.project('chat-1'),
      ]);
    });

    it('saves silently when given no success line, and sends a whole request as it is', async () => {
      const { fetchImpl, requests } = routedFetch({ 'PUT /api/v1/chats/chat-1': {} });
      vi.stubGlobal('fetch', fetchImpl);

      const writer = inContext(() => injectPatchChat('chat-1'));
      expect(await writer.update({ turnMode: 'manual' } as never, { failure: 'No' })).toBe(true);

      expect(requests[0]?.body).toEqual({ turnMode: 'manual' });
      expect(feedback.said).toEqual([]);
    });

    it('reports the server sentence on a refusal, resolves false and still refreshes', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.stubGlobal(
        'fetch',
        routedFetch({
          'PUT /api/v1/chats/chat-1': new Response(JSON.stringify({ error: 'That project is gone' }), { status: 404 }),
        }).fetchImpl,
      );
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      const onSaved = vi.fn();

      const writer = inContext(() => injectPatchChat('chat-1', { onSaved }));
      const ok = await writer.patch({ projectId: 'p-gone' } as never, { failure: 'The chat could not be moved' });

      expect(ok).toBe(false);
      expect(feedback.said).toEqual([['error', 'That project is gone']]);
      expect(onSaved).not.toHaveBeenCalled();
      expect(invalidate).toHaveBeenCalledTimes(3);
    });

    it('says which field is being saved while the write is in flight', async () => {
      let release!: (response: Response) => void;
      vi.stubGlobal(
        'fetch',
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      );

      const writer = inContext(() => injectPatchChat('chat-1'));
      expect(writer.isSaving('title')).toBe(false);
      const pending = writer.patch({ title: 'Renamed' }, { failure: 'No' });

      await settled(() => expect(writer.isSaving('title')).toBe(true));
      expect(writer.isSaving('projectId')).toBe(false);

      release(jsonResponse({}));
      await pending;
      await settled(() => expect(writer.isSaving('title')).toBe(false));
    });

    it('writes to the chat its signal names at the time of the write', async () => {
      const { fetchImpl, requests } = routedFetch({
        'PUT /api/v1/chats/chat-1': {},
        'PUT /api/v1/chats/chat-2': {},
      });
      vi.stubGlobal('fetch', fetchImpl);
      const chatId = signal('chat-1');

      const writer = inContext(() => injectPatchChat(chatId));
      await writer.patch({ title: 'First' }, { failure: 'No' });
      chatId.set('chat-2');
      await writer.patch({ title: 'Second' }, { failure: 'No' });

      expect(requests.map((request) => request.url)).toEqual(['/api/v1/chats/chat-1', '/api/v1/chats/chat-2']);
    });
  });

  it('a writer cannot be made where nothing provides the feedback door', () => {
    TestBed.resetTestingModule();
    configureQueryTestBed(queryClient);

    expect(() => inContext(() => injectPatchChat('chat-1'))).toThrow(/DataFeedback/);
    expect(() => inContext(() => injectChatSettingsMutation())).toThrow(/DataFeedback/);
  });
});
