import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { QueryClient, QueryKey } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import {
  configureQueryTestBed,
  createTestQueryClient,
  inContext,
  routedFetch,
  type RecordedRequest,
} from '../testing/query-harness';
import { injectCharactersList, type CharactersListFilters } from './characters-list';
import { injectDocumentStores } from './document-stores';
import { DataFeedback } from './feedback';
import { injectGroups } from './groups';
import { injectPlugins, pluginProblemCount } from './plugins';
import {
  injectApiKeys,
  injectConnectionProfiles,
  injectEmbeddingProfiles,
  injectImageProfiles,
  injectInvalidateProfileLists,
  injectPromptTemplates,
  injectProviders,
  injectRoleplayTemplates,
  providersLoadErrorMessage,
} from './profiles';
import { injectCreateProject, injectProjects } from './projects';
import { injectTags } from './tags';

const ROWS = [
  { id: 'one', name: 'Ottoline' },
  { id: 'two', name: 'Thaddeus' },
];

class RecordingFeedback extends DataFeedback {
  readonly said: Array<[kind: 'success' | 'error', message: string]> = [];
  success(message: string) {
    this.said.push(['success', message]);
  }
  error(message: string) {
    this.said.push(['error', message]);
  }
}

describe('the entity list read functions', () => {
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

  /** Each binding: what it mirrors, where it reads, the key it caches under, and its envelope. */
  const BINDINGS: Array<{
    name: string;
    mirrors: string;
    read: () => { data: () => unknown };
    url: string;
    key: QueryKey;
    envelope: object;
  }> = [
    {
      name: 'injectConnectionProfiles',
      mirrors: 'useConnectionProfilesQuery',
      read: () => injectConnectionProfiles(),
      url: '/api/v1/connection-profiles',
      key: queryKeys.connectionProfiles.all,
      envelope: { profiles: ROWS },
    },
    {
      name: 'injectImageProfiles',
      mirrors: 'useImageProfilesQuery',
      read: () => injectImageProfiles(),
      url: '/api/v1/image-profiles',
      key: queryKeys.imageProfiles.all,
      envelope: { profiles: ROWS },
    },
    {
      name: 'injectEmbeddingProfiles',
      mirrors: 'useEmbeddingProfilesQuery',
      read: () => injectEmbeddingProfiles(),
      url: '/api/v1/embedding-profiles',
      key: queryKeys.embeddingProfiles.all,
      envelope: { profiles: ROWS },
    },
    {
      name: 'injectApiKeys',
      mirrors: 'useApiKeysQuery',
      read: () => injectApiKeys<{ id: string }>(),
      url: '/api/v1/api-keys',
      key: queryKeys.apiKeys.all,
      envelope: { apiKeys: ROWS },
    },
    {
      name: 'injectRoleplayTemplates',
      mirrors: 'useRoleplayTemplatesQuery',
      read: () => injectRoleplayTemplates(),
      url: '/api/v1/roleplay-templates',
      key: queryKeys.roleplayTemplates.all,
      envelope: ROWS,
    },
    {
      name: 'injectPromptTemplates',
      mirrors: 'usePromptTemplatesQuery',
      read: () => injectPromptTemplates(),
      url: '/api/v1/prompt-templates',
      key: queryKeys.promptTemplates.list(),
      envelope: { templates: ROWS },
    },
    {
      name: 'injectProviders',
      mirrors: 'useProvidersQuery',
      read: () => injectProviders<{ id: string; name: string }>(),
      url: '/api/v1/providers',
      key: queryKeys.providers.all,
      envelope: { providers: ROWS },
    },
    {
      name: 'injectProjects',
      mirrors: 'useProjectsQuery',
      read: () => injectProjects(),
      url: '/api/v1/projects',
      key: queryKeys.projects.list(),
      envelope: { projects: ROWS },
    },
    {
      name: 'injectDocumentStores',
      mirrors: 'useDocumentStoresQuery',
      read: () => injectDocumentStores(),
      url: '/api/v1/mount-points',
      key: queryKeys.mountPoints.list(),
      envelope: { mountPoints: ROWS },
    },
    {
      name: 'injectGroups',
      mirrors: 'useGroupsQuery',
      read: () => injectGroups(),
      url: '/api/v1/groups',
      key: queryKeys.groups.list(),
      envelope: { groups: ROWS },
    },
    {
      name: 'injectTags',
      mirrors: 'useTagsQuery',
      read: () => injectTags(),
      url: '/api/v1/tags',
      key: queryKeys.tags.list(),
      envelope: { tags: ROWS },
    },
    {
      name: 'injectCharactersList',
      mirrors: 'useCharactersList',
      read: () => injectCharactersList<{ id: string; name: string }>(),
      url: '/api/v1/characters',
      key: queryKeys.characters.list(undefined),
      envelope: { characters: ROWS },
    },
  ];

  for (const binding of BINDINGS) {
    it(`${binding.name} (${binding.mirrors}) reads ${binding.url}, unwraps it and caches it under the shared key`, async () => {
      const { fetchImpl, requests } = routedFetch({ [`GET ${binding.url}`]: binding.envelope });
      vi.stubGlobal('fetch', fetchImpl);

      const query = inContext(binding.read);

      await settled(() => expect(query.data()).toEqual(ROWS));
      expect(requests.map((request) => request.url)).toEqual([binding.url]);
      expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
      expect(queryClient.getQueryData(binding.key)).toEqual(binding.envelope);
    });
  }

  describe('injectCharactersList', () => {
    it('folds the filters into the address and the key', async () => {
      const { fetchImpl, requests } = routedFetch({
        'GET /api/v1/characters?controlledBy=user&archived=include&npc=false': { characters: [ROWS[0]] },
      });
      vi.stubGlobal('fetch', fetchImpl);
      const filters: CharactersListFilters = { controlledBy: 'user', archived: 'include', npc: false };

      const query = inContext(() => injectCharactersList<{ id: string; name: string }>(filters));

      await settled(() => expect(query.data()).toEqual([ROWS[0]]));
      expect(requests).toHaveLength(1);
      expect(queryClient.getQueryData(queryKeys.characters.list(filters))).toEqual({ characters: [ROWS[0]] });
    });

    it('does not split the cache from the bare list for undefined filter values', async () => {
      const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/characters': { characters: ROWS } });
      vi.stubGlobal('fetch', fetchImpl);

      const bare = inContext(() => injectCharactersList<{ id: string; name: string }>());
      const blank = inContext(() =>
        injectCharactersList<{ id: string; name: string }>({ controlledBy: undefined, npc: undefined }),
      );

      await settled(() => {
        expect(bare.data()).toEqual(ROWS);
        expect(blank.data()).toEqual(ROWS);
      });
      expect(requests).toHaveLength(1);
    });

    it('reads again when a filter signal changes, and every filter falls under characters.all', async () => {
      const { fetchImpl, requests } = routedFetch({
        'GET /api/v1/characters': { characters: ROWS },
        'GET /api/v1/characters?controlledBy=llm': { characters: [ROWS[1]] },
      });
      vi.stubGlobal('fetch', fetchImpl);
      const filters = signal<CharactersListFilters | undefined>(undefined);

      const query = inContext(() => injectCharactersList<{ id: string; name: string }>(filters));
      await settled(() => expect(query.data()).toEqual(ROWS));

      filters.set({ controlledBy: 'llm' });
      await settled(() => expect(query.data()).toEqual([ROWS[1]]));

      // The `characters` realtime topic and every character write sweep this prefix.
      await queryClient.invalidateQueries({ queryKey: queryKeys.characters.all });
      await settled(() => expect(requests.length).toBe(3));
      expect(requests[2]?.url).toBe('/api/v1/characters?controlledBy=llm');
    });
  });

  describe('injectPlugins', () => {
    it('keeps the envelope, and select narrows it', async () => {
      const envelope = {
        plugins: [{ name: 'calliope-press' }, { name: 'gaslight', loadErrors: ['no default export'] }],
        stats: { total: 2, enabled: 2, disabled: 0, errors: 1, initialized: true },
        errors: [{ plugin: 'bent-nib' }],
      };
      const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/plugins': envelope });
      vi.stubGlobal('fetch', fetchImpl);

      const whole = inContext(() => injectPlugins());
      const problems = inContext(() => injectPlugins({ select: pluginProblemCount }));

      await settled(() => {
        expect(whole.data()).toEqual(envelope);
        // One the scan refused, one switched on that failed to load.
        expect(problems.data()).toBe(2);
      });
      expect(requests).toHaveLength(1);
      expect(queryClient.getQueryData(queryKeys.plugins.list())).toEqual(envelope);
    });
  });

  describe('injectInvalidateProfileLists', () => {
    it('refreshes only the lists it is given', async () => {
      const { fetchImpl, requests } = routedFetch({
        'GET /api/v1/connection-profiles': { profiles: ROWS },
        'GET /api/v1/image-profiles': { profiles: ROWS },
        'GET /api/v1/api-keys': { apiKeys: [] },
      });
      vi.stubGlobal('fetch', fetchImpl);

      const connection = inContext(() => injectConnectionProfiles());
      const image = inContext(() => injectImageProfiles());
      const keys = inContext(() => injectApiKeys());
      const invalidate = inContext(() => injectInvalidateProfileLists());
      await settled(() => {
        expect(connection.data()).toEqual(ROWS);
        expect(image.data()).toEqual(ROWS);
        expect(keys.data()).toEqual([]);
      });
      requests.length = 0;

      await invalidate('connectionProfiles', 'apiKeys');
      await settled(() => expect(requests.length).toBe(2));
      expect(requests.map((request) => request.url).sort()).toEqual([
        '/api/v1/api-keys',
        '/api/v1/connection-profiles',
      ]);
    });
  });

  describe('providersLoadErrorMessage', () => {
    it('is null while the list reads fine, and words a failure', async () => {
      expect(providersLoadErrorMessage(null)).toBeNull();
      vi.stubGlobal(
        'fetch',
        routedFetch({
          'GET /api/v1/providers': new Response(JSON.stringify({ error: 'The registry is shut' }), { status: 500 }),
        }).fetchImpl,
      );
      const providers = inContext(() => injectProviders());
      await settled(() => expect(providers.isError()).toBe(true));
      expect(providersLoadErrorMessage(providers.error())).toBe(
        'The roster of providers could not be fetched (The registry is shut).',
      );
    });
  });

  describe('injectCreateProject', () => {
    it('posts the project, re-reads every project list and says so', async () => {
      let projects = [...ROWS];
      const { fetchImpl, requests } = routedFetch({
        'GET /api/v1/projects': () => ({ projects }),
        'POST /api/v1/projects': (request: RecordedRequest) => {
          const made = { id: 'three', name: (request.body as { name: string }).name };
          projects = [...projects, made];
          return { project: made };
        },
      });
      vi.stubGlobal('fetch', fetchImpl);

      const list = inContext(() => injectProjects());
      const create = inContext(() => injectCreateProject());
      await settled(() => expect(list.data()).toHaveLength(2));

      const made = await create('The Brass Folio', null);

      expect(made).toEqual({ id: 'three', name: 'The Brass Folio' });
      expect(requests.find((request) => request.method === 'POST')?.body).toEqual({
        name: 'The Brass Folio',
        description: null,
      });
      await settled(() => expect(list.data()).toHaveLength(3));
      expect(feedback.said).toEqual([['success', 'Project created successfully!']]);
    });

    it('resolves null and reports the server sentence on a refusal', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.stubGlobal(
        'fetch',
        routedFetch({
          'POST /api/v1/projects': new Response(JSON.stringify({ error: 'A project of that name exists' }), {
            status: 409,
          }),
        }).fetchImpl,
      );
      const create = inContext(() => injectCreateProject());

      expect(await create('The Brass Folio', null)).toBeNull();
      expect(feedback.said).toEqual([['error', 'A project of that name exists']]);
    });
  });
});
