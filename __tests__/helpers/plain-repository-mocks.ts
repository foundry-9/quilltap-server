/**
 * One `getRepositories()` mock from a suite's two mock containers.
 *
 * Retired: a new suite uses `fakeRepositories` (`./fake-repositories.ts`).
 *
 * Until refactor-4-17-data-model-leftovers Phase 8, code read the user's rows
 * through a per-user scoped container (retired in Phase 8) and
 * everything else through `getRepositories()`, and many suites mock the two
 * separately. The code now reads both through `getRepositories()`, calling
 * the base methods the scoped container used to call, which since Phase 9 take
 * no `userId`:
 *
 * | scoped (retired)                 | base, as called now               |
 * |----------------------------------|-----------------------------------|
 * | `X.findAll()`                    | `X.findAll()`                     |
 * | `connections.getAllApiKeys()`    | `connections.getApiKeys()`        |
 * | `connections.findApiKeyById(id)` | `connections.findApiKeyById(id)`  |
 * | `connections.findDefault()`      | `connections.findDefault()`       |
 * | `llmLogs.countByUserId()`        | `llmLogs.count()`                 |
 * | the `llmLogs` statistics         | the same                          |
 *
 * `plainRepositoryMocks(global, scoped)` lays the scoped mock under those base
 * names (each forwards to the suite's own `jest.fn`, so the suite's assertions
 * on its mocks hold unchanged) and merges
 * it with the global mock, key by key. Where both mocks define a method:
 *
 * - a method the retired scoped container never exposed on that repository
 *   (or a repository it did not carry at all) could only ever have been
 *   reached through the global mock, so the global one is kept;
 * - otherwise both were reachable, and the merge throws: the suite has to say
 *   which one the merged container answers with.
 */

/** What the retired scoped container exposed, per repository (`*`: the whole global repository). */
const GENERIC = ['findAll', 'findById', 'create', 'update', 'delete'];
const SCOPED_SURFACE: Record<string, readonly string[] | '*'> = {
  characters: GENERIC,
  tags: GENERIC,
  files: GENERIC,
  imageProfiles: GENERIC,
  embeddingProfiles: GENERIC,
  chats: [...GENERIC, 'findByCharacterId', 'getMessages', 'getLastPlayedMessageAt', 'addMessage', 'setParticipantStatus'],
  connections: [...GENERIC, 'findDefault', 'getAllApiKeys', 'findApiKeyById', 'createApiKey', 'updateApiKey', 'deleteApiKey'],
  memories: ['findByCharacterId', 'findById', 'create'],
  llmLogs: [
    ...GENERIC, 'countByUserId', 'getTotalTokenUsage', 'hasProfileAttributionColumns', 'getStatsByType',
    'getStatsByProfile', 'getMedianDurationByProfile', 'getCacheStats',
  ],
  projects: '*',
  groups: '*',
  groupCharacterMembers: '*',
  groupDocMountLinks: '*',
};

/** The names the scoped surface is called by now (see the table above). */
const RENAMED_TO: Record<string, string> = {
  getAllApiKeys: 'getApiKeys',
  countByUserId: 'count',
};

function onScopedSurface(key: string, method: string): boolean {
  const surface = SCOPED_SURFACE[key];
  if (surface === undefined) return false;
  if (surface === '*') return true;
  return surface.some((name) => name === method || RENAMED_TO[name] === method);
}

/** Repositories the retired scoped container filtered by owner. */
const OWNER_FILTERED = new Set([
  'characters',
  'chats',
  'tags',
  'connections',
  'imageProfiles',
  'embeddingProfiles',
  'files',
  'llmLogs',
]);

/** Scoped method name → the base name it is called by now. */
const RENAMED_PER_REPOSITORY: Record<string, Record<string, string>> = {
  connections: { getAllApiKeys: 'getApiKeys' },
  llmLogs: { countByUserId: 'count' },
};

type Fn = (...args: unknown[]) => unknown;
type Repo = Record<string, unknown>;
type Container = Record<string, unknown>;

/** The scoped repository's methods under the names the code calls now. */
function asBaseRepository(key: string, scoped: Repo): Repo {
  const out: Repo = { ...scoped };
  if (!OWNER_FILTERED.has(key)) return out;

  for (const [from, to] of Object.entries(RENAMED_PER_REPOSITORY[key] ?? {})) {
    if (typeof scoped[from] === 'function') {
      const fn = scoped[from] as Fn;
      delete out[from];
      out[to] = (...args: unknown[]) => fn(...args);
    }
  }
  return out;
}

function isObject(value: unknown): value is Repo {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}

/**
 * One repository from the two mocks of it. Own methods are merged (a method
 * both define differently throws); a name neither defines is looked up on the
 * global mock and then the scoped one, so a suite's auto-stubbing `Proxy`
 * keeps answering.
 */
function mergeRepository(key: string, global: unknown, scoped: unknown): unknown {
  if (!isObject(scoped)) return global !== undefined ? global : scoped;
  const base = asBaseRepository(key, scoped);
  if (!isObject(global)) return withFallback(base, [scoped]);
  const combined: Repo = { ...global };
  for (const [method, fn] of Object.entries(base)) {
    if (method in combined && combined[method] !== fn) {
      // Unreachable through the scoped container: the global mock answered.
      if (!onScopedSurface(key, method)) continue;
      throw new Error(`plainRepositoryMocks: both mocks define ${key}.${method}; pick one in the suite`);
    }
    combined[method] = fn;
  }
  return withFallback(combined, [global, base, scoped]);
}

function withFallback(target: Repo, fallbacks: unknown[]): Repo {
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return (obj as Record<string | symbol, unknown>)[prop];
      for (const fallback of fallbacks) {
        if (!isObject(fallback)) continue;
        const value = (fallback as Record<string | symbol, unknown>)[prop];
        if (value !== undefined) return value;
      }
      return undefined;
    },
  });
}

export function plainRepositoryMocks<T = Container>(global: object = {}, scoped: object = {}): T {
  const globalContainer = global as Container;
  const scopedContainer = scoped as Container;
  const cache = new Map<string | symbol, unknown>();
  return new Proxy({} as Container, {
    get(_target, key) {
      if (cache.has(key)) return cache.get(key);
      if (typeof key !== 'string' || key === 'userId' || key === 'then') {
        return key === 'userId' || key === 'then' ? undefined : globalContainer[key as unknown as string];
      }
      const value = mergeRepository(key, globalContainer[key], scopedContainer[key]);
      cache.set(key, value);
      return value;
    },
    has(_target, key) {
      return typeof key === 'string' && (key in globalContainer || key in scopedContainer);
    },
    ownKeys() {
      return [...new Set([...Reflect.ownKeys(globalContainer), ...Reflect.ownKeys(scopedContainer)])].filter((k) => k !== 'userId');
    },
    getOwnPropertyDescriptor(_target, key) {
      return { configurable: true, enumerable: true, writable: false, value: (this as ProxyHandler<Container>).get!({}, key, undefined) };
    },
  }) as T;
}
