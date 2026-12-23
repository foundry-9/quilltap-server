import { signal, type Provider } from '@angular/core';
import { Router } from '@angular/router';
import type { QueryClient } from '@tanstack/angular-query';
import { expect, vi } from 'vitest';

import type { CastingDefaults } from '@/lib/chat/opening/defaults.types';
import type { NewChatOptions } from '@/lib/ui/new-chat/new-chat-form';
import type { Character } from '@/lib/ui/new-chat/types';

import { DataFeedback } from '../../data/feedback';
import { RealtimeService } from '../../data/realtime.service';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RecordedRequest } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceService } from '../../workspace/workspace.service';
import { NewChatRequest } from './new-chat-request';

/** Helpers for the New Chat dialog's specs: a made-up roster, a server for it, and the shell it reaches for. */

export const PROFILE_ID = 'profile-1';

export const ODILE: Character = { id: 'odile', name: 'Odile Marchbanks', title: 'Harbour pilot' };
export const TOBIAS: Character = { id: 'tobias', name: 'Tobias Fenn' };
/** "You play this character" is on. */
export const WREN: Character = { id: 'wren', name: 'Wren Ashdown', controlledBy: 'user' };
export const MINA: Character = { id: 'mina', name: 'Mina Calloway', controlledBy: 'user' };

/** The server's defaults: the moor for one, the atrium once Tobias is there. */
export function defaultsFor(characterIds: string[]): CastingDefaults {
  const both = characterIds.includes(TOBIAS.id);
  return {
    title: 'Chat with Odile Marchbanks',
    timestampConfig: null,
    imageProfileId: null,
    roleplayTemplateId: both ? 'tpl-duet' : 'tpl-solo',
    avatarGenerationEnabled: null,
    toolDefaults: { disabledTools: [], disabledToolGroups: [] },
    documentEditingMode: false,
    conciergeState: 'moderated',
    scenario: { kind: 'general', path: both ? 'Scenarios/atrium.md' : 'Scenarios/moor.md' },
    outfitModes: {},
    previousOutfits: null,
    disguiseModes: {},
    previousDisguises: {},
  };
}

export const MOOR = { path: 'Scenarios/moor.md', filename: 'moor.md', name: 'The Moor', isDefault: false, body: 'A foggy moor at dawn.' };
export const ATRIUM = { path: 'Scenarios/atrium.md', filename: 'atrium.md', name: 'The Atrium', isDefault: true, body: 'Glass overhead.' };

/** What the made-up server answers; a spec changes it before or during a test. */
export interface FakeServer {
  characters: Character[];
  profiles: Array<{ id: string; name: string; provider?: string; modelName?: string }>;
  imageProfiles: Array<{ id: string; name: string; provider: string; modelName: string }>;
  projects: Array<{ id: string; name: string; color?: string | null }>;
  templates: Array<{ id: string; name: string; isBuiltIn?: boolean }>;
  settings: Record<string, unknown>;
  generalScenarios: (typeof MOOR)[];
  projectScenarios: (typeof MOOR)[];
  groupScenarios: Array<{ groupId: string; groupName: string; scenarios: (typeof MOOR)[] }>;
  defaults: (characterIds: string[]) => CastingDefaults;
  /** How long a roster read takes. */
  rosterDelayMs: number;
  /** Answers `POST /api/v1/chats`. */
  create: () => Response;
}

export function fakeServer(overrides: Partial<FakeServer> = {}): FakeServer {
  return {
    characters: [ODILE, TOBIAS, WREN],
    profiles: [{ id: PROFILE_ID, name: 'Lamplight', provider: 'OPENAI', modelName: 'lamp-1' }],
    imageProfiles: [],
    projects: [],
    templates: [
      { id: 'tpl-solo', name: 'Solo Style', isBuiltIn: true },
      { id: 'tpl-duet', name: 'Duet Style' },
    ],
    settings: {},
    generalScenarios: [MOOR, ATRIUM],
    projectScenarios: [],
    groupScenarios: [],
    defaults: defaultsFor,
    rosterDelayMs: 0,
    create: () => Response.json({ chat: { id: 'chat-new' } }, { status: 201 }),
    ...overrides,
  };
}

export interface NewChatBed {
  server: FakeServer;
  requests: RecordedRequest[];
  queryClient: QueryClient;
  openTab: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  /** The body of the one create request. */
  created: () => Record<string, unknown>;
}

/** Stub `fetch` with the server and configure the test bed with the dialog's surroundings. */
export function newChatBed(
  options: NewChatOptions = {},
  overrides: Partial<FakeServer> = {},
  { characterName = '', queryClient = createTestQueryClient(), providers = [] as Provider[] } = {},
): NewChatBed {
  const server = fakeServer(overrides);
  const answer = (request: RecordedRequest): unknown => {
    const url = new URL(request.url, 'http://quilltap.test');
    if (request.method === 'POST' && url.pathname === '/api/v1/chats') return server.create();
    if (url.searchParams.get('action') === 'casting-defaults') {
      return { defaults: server.defaults((url.searchParams.get('characterIds') ?? '').split(',')) };
    }
    switch (url.pathname) {
      case '/api/v1/characters':
        return { characters: server.characters };
      case '/api/v1/connection-profiles':
        return { profiles: server.profiles };
      case '/api/v1/image-profiles':
        return { profiles: server.imageProfiles };
      case '/api/v1/projects':
        return { projects: server.projects };
      case '/api/v1/roleplay-templates':
        return server.templates;
      case '/api/v1/settings/chat':
        return server.settings;
      case '/api/v1/system/unlock':
        return { state: 'resolved' };
      case '/api/v1/scenarios':
        return { scenarios: server.generalScenarios };
      case '/api/v1/groups':
        return { groupScenarios: server.groupScenarios };
      case '/api/v1/providers':
        return { providers: [] };
      default:
        if (/^\/api\/v1\/projects\/[^/]+\/scenarios$/.test(url.pathname)) return { scenarios: server.projectScenarios };
        return undefined;
    }
  };
  const requests: RecordedRequest[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${String(input)}`;
    const one = routedFetch({ [key]: (request) => answer(request) ?? new Response(null, { status: 404 }) });
    const response = await one.fetchImpl(input, init);
    requests.push(...one.requests);
    if (server.rosterDelayMs && String(input).startsWith('/api/v1/characters')) {
      await new Promise((resolve) => setTimeout(resolve, server.rosterDelayMs));
    }
    return response;
  });

  const openTab = vi.fn();
  const close = vi.fn();
  configureQueryTestBed(queryClient, [
    { provide: WorkspaceService, useValue: { openTab } },
    { provide: DataFeedback, useExisting: ToastService },
    { provide: Router, useValue: { navigateByUrl: vi.fn() } },
    { provide: RealtimeService, useValue: { onTopic: vi.fn(), refetchInterval: () => false, connected: signal(true) } },
    {
      provide: NewChatRequest,
      useValue: { options: signal(options), characterName: signal(characterName), close } satisfies NewChatRequest,
    },
    ...providers,
  ]);

  return {
    server,
    requests,
    queryClient,
    openTab,
    close,
    created: () => {
      const posts = requests.filter((r) => r.method === 'POST' && r.url === '/api/v1/chats');
      expect(posts).toHaveLength(1);
      return posts[0]?.body as Record<string, unknown>;
    },
  };
}
