import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { charactersListUrl } from '@/lib/query/entity-lists';
import { queryKeys } from '@/lib/query/keys';

import { clearBody } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, inContext, routedFetch, type RecordedRequest } from '../testing/query-harness';
import { WorkspaceSession, type WorkspaceSessionStatus } from './session';
import { ShellBridgeService } from './shell-bridge.service';

type BridgeWindow = { quilltap?: unknown };

const setBridge = (bridge: unknown) => {
  (window as BridgeWindow).quilltap = bridge;
};

afterEach(() => {
  clearBody();
  delete (window as BridgeWindow).quilltap;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ShellBridgeService', () => {
  describe('in a plain browser', () => {
    it('cannot open a folder, and opening one does nothing', () => {
      const shell = TestBed.inject(ShellBridgeService);
      expect(shell.canOpenPath).toBe(false);
      expect(() => shell.openPath('/home/ottoline/.quilltap')).not.toThrow();
    });

    it('never calls a navigation handler, and hands back a function that stops nothing', () => {
      const shell = TestBed.inject(ShellBridgeService);
      const handler = vi.fn();
      const stop = shell.onNavigate(handler);
      expect(typeof stop).toBe('function');
      expect(() => stop()).not.toThrow();
      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe('openPath', () => {
    it('can open a folder when the shell offers the method, and passes the path on', () => {
      const openPath = vi.fn(async () => {});
      setBridge({ openPath });
      const shell = TestBed.inject(ShellBridgeService);
      expect(shell.canOpenPath).toBe(true);
      shell.openPath('/home/ottoline/.quilltap');
      expect(openPath).toHaveBeenCalledWith('/home/ottoline/.quilltap');
    });

    it('cannot under an older shell without the method', () => {
      setBridge({ onNavigate: vi.fn() });
      const shell = TestBed.inject(ShellBridgeService);
      expect(shell.canOpenPath).toBe(false);
      expect(() => shell.openPath('/home/ottoline/.quilltap')).not.toThrow();
    });

    it('asks the bridge at the moment of the call, not when the service was made', () => {
      const shell = TestBed.inject(ShellBridgeService);
      expect(shell.canOpenPath).toBe(false);
      setBridge({ openPath: vi.fn(async () => {}) });
      expect(shell.canOpenPath).toBe(true);
    });
  });

  describe('onNavigate', () => {
    it('registers the handler with the shell’s native menu', () => {
      let registered: ((itemId: string) => void) | null = null;
      setBridge({
        onNavigate: (handler: (itemId: string) => void) => {
          registered = handler;
          return () => {};
        },
      });
      const handler = vi.fn();
      TestBed.inject(ShellBridgeService).onNavigate(handler);

      (registered as ((itemId: string) => void) | null)?.('settings');
      expect(handler).toHaveBeenCalledWith('settings');
    });

    it('hands back the shell’s own unsubscribe', () => {
      const unsubscribe = vi.fn();
      setBridge({ onNavigate: () => unsubscribe });
      const stop = TestBed.inject(ShellBridgeService).onNavigate(vi.fn());
      expect(unsubscribe).not.toHaveBeenCalled();
      stop();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it('hands back a harmless function when the shell returns none', () => {
      const register = vi.fn(() => undefined);
      setBridge({ onNavigate: register });
      const stop = TestBed.inject(ShellBridgeService).onNavigate(vi.fn());
      expect(register).toHaveBeenCalledTimes(1);
      expect(() => stop()).not.toThrow();
    });

    it('registers nothing under a shell without the method', () => {
      setBridge({ openPath: vi.fn() });
      const handler = vi.fn();
      const stop = TestBed.inject(ShellBridgeService).onNavigate(handler);
      expect(() => stop()).not.toThrow();
      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe('feedDictionary', () => {
    const CHARACTERS = `GET ${charactersListUrl()}`;
    let queryClient: QueryClient;
    let requests: RecordedRequest[];
    let characters: { id: string; name?: string | null }[];
    let setDictionaryWords: ReturnType<typeof vi.fn<(words: string[]) => Promise<void>>>;
    const status = signal<WorkspaceSessionStatus>('authenticated');

    const start = () => {
      const routed = routedFetch({ [CHARACTERS]: () => ({ characters }) });
      requests = routed.requests;
      vi.stubGlobal('fetch', routed.fetchImpl);
      queryClient = createTestQueryClient();
      configureQueryTestBed(queryClient, [
        {
          provide: WorkspaceSession,
          useValue: { status, instanceId: signal('test-instance'), user: signal({ id: 'u1', name: 'Test' }) },
        },
      ]);
      const shell = TestBed.inject(ShellBridgeService);
      inContext(() => shell.feedDictionary());
      TestBed.tick();
    };

    const pushed = async (times: number) => {
      await vi.waitFor(() => {
        TestBed.tick();
        expect(setDictionaryWords).toHaveBeenCalledTimes(times);
      });
    };

    beforeEach(() => {
      status.set('authenticated');
      setDictionaryWords = vi.fn(async () => {});
      characters = [
        { id: 'c-1', name: 'Ottoline Vance' },
        { id: 'c-2', name: 'Barnaby Quillfeather-Stroud' },
      ];
    });

    afterEach(() => {
      queryClient?.clear();
    });

    it('asks for nothing outside the desktop shell', async () => {
      start();
      await new Promise((resolve) => setTimeout(resolve, 0));
      TestBed.tick();
      expect(requests).toEqual([]);
    });

    it('asks for nothing under a shell with no spell-checker dictionary', async () => {
      setBridge({ openPath: vi.fn() });
      start();
      await new Promise((resolve) => setTimeout(resolve, 0));
      TestBed.tick();
      expect(requests).toEqual([]);
    });

    it('pushes the characters’ names, a word at a time', async () => {
      setBridge({ setDictionaryWords });
      start();
      await pushed(1);
      expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([CHARACTERS]);
      expect(setDictionaryWords).toHaveBeenCalledWith(['Ottoline', 'Vance', 'Barnaby', 'Quillfeather', 'Stroud']);
    });

    it('leaves out a character with no name, one-letter words and numbers, and says each word once', async () => {
      setBridge({ setDictionaryWords });
      characters = [
        { id: 'c-1', name: 'Ottoline Vance' },
        { id: 'c-2', name: null },
        { id: 'c-3', name: '' },
        { id: 'c-4' },
        { id: 'c-5', name: 'Vance X 42 Pennywhistle' },
      ];
      start();
      await pushed(1);
      expect(setDictionaryWords).toHaveBeenCalledWith(['Ottoline', 'Vance', 'Pennywhistle']);
    });

    it('waits for the session before reading the list', async () => {
      setBridge({ setDictionaryWords });
      status.set('loading');
      start();
      await new Promise((resolve) => setTimeout(resolve, 0));
      TestBed.tick();
      expect(requests).toEqual([]);
      expect(setDictionaryWords).not.toHaveBeenCalled();

      status.set('authenticated');
      await pushed(1);
      expect(requests).toHaveLength(1);
    });

    it('pushes again whenever the list changes', async () => {
      setBridge({ setDictionaryWords });
      start();
      await pushed(1);

      characters = [...characters, { id: 'c-3', name: 'Isadora Marchbanks' }];
      await queryClient.invalidateQueries({ queryKey: queryKeys.characters.all });
      await pushed(2);
      expect(setDictionaryWords).toHaveBeenLastCalledWith([
        'Ottoline',
        'Vance',
        'Barnaby',
        'Quillfeather',
        'Stroud',
        'Isadora',
        'Marchbanks',
      ]);
    });

    it('logs a push the shell refuses, and carries on', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      setDictionaryWords.mockRejectedValue(new Error('The dictionary is shut'));
      setBridge({ setDictionaryWords });
      start();
      await pushed(1);
      await vi.waitFor(() =>
        expect(logged).toHaveBeenCalledWith('[spellcheck-feed] push failed', { error: 'The dictionary is shut' }),
      );
    });
  });
});
