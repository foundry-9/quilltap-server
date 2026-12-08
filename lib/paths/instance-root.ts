/**
 * Which instance: the one resolver the server and the npm CLI share.
 *
 * Pure: everything it needs about the process (the environment, the home
 * folder, the platform, whether this is the Docker image, the instance
 * registry) is an argument, so the CLI runs this same code from its core
 * bundle (`lib/cli-core/index.ts` → `packages/quilltap/lib/cli-core.generated.js`).
 * The server takes `platformAppDir` and `expandHome` from here for its own
 * default folder and for `QUILLTAP_DATA_DIR`; it keeps its own Docker test
 * (`isDockerEnvironment` in `lib/paths.ts`).
 *
 * An instance root holds `data/`, `files/`, `logs/` and `themes/`.
 *
 * @module paths/instance-root
 */

import path from 'path';
import { getErrorMessage } from '@/lib/error-utils';

export type InstanceRootSource =
  'data-dir-flag' | 'instance-flag' | 'environment' | 'registered-default' | 'platform-default';

/**
 * How far a resolution may fall back when no flag names an instance:
 * `all` (the subcommands), `no-registered-default` (starting the server),
 * `explicit-only` (`instances restore-key`, which rebuilds a key file).
 */
export type InstanceFallbacks = 'all' | 'no-registered-default' | 'explicit-only';

export interface RegisteredInstance {
  name: string;
  path: string;
  passphrase?: string;
}

export interface InstanceRoot {
  /** Absolute; holds data/, files/, logs/, themes/. */
  root: string;
  /** root + '/data' */
  dataDir: string;
  source: InstanceRootSource;
  /** The registry entry, when a flag or the registered default named one. */
  instance: RegisteredInstance | null;
  /** Set when a registered default exists but could not be used. */
  unusableDefault?: { name: string; reason: string };
}

export interface ResolveInstanceRootRequest {
  dataDir?: string;
  instance?: string;
  fallbacks: InstanceFallbacks;
  env: Readonly<Record<string, string | undefined>>;
  homedir: string;
  platform: NodeJS.Platform;
  inDocker: boolean;
  /** Throws for an unknown name. */
  lookupInstance(name: string): RegisteredInstance;
  defaultInstanceName(): string | null;
  /**
   * Whether a folder exists. Asked only of the registered default: a default
   * whose folder is gone cannot be used. A flag that names a missing folder is
   * taken at its word (starting the server creates it).
   */
  folderExists(p: string): boolean;
}

export const DOCKER_INSTANCE_ROOT = '/app/quilltap';

export type InstanceRootErrorCode = 'both-flags' | 'no-target';

export class InstanceRootError extends Error {
  readonly code: InstanceRootErrorCode;

  constructor(code: InstanceRootErrorCode, message: string) {
    super(message);
    this.name = 'InstanceRootError';
    this.code = code;
  }
}

/** The path flavour of the platform the answer is for. */
function pathFor(platform: NodeJS.Platform): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix;
}

/** A leading `~` becomes the home folder (`~/x`, and `~x` as `<home>/x`). */
export function expandHome(p: string, homedir: string): string {
  return p.startsWith('~') ? path.join(homedir, p.slice(1)) : p;
}

/**
 * The per-user Quilltap folder outside Docker: the platform default instance
 * root, and where the CLI keeps its instance registry.
 */
export function platformAppDir(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  homedir: string,
): string {
  const p = pathFor(platform);
  switch (platform) {
    case 'darwin':
      return p.join(homedir, 'Library', 'Application Support', 'Quilltap');
    case 'win32':
      return p.join(env.APPDATA || p.join(homedir, 'AppData', 'Roaming'), 'Quilltap');
    default:
      return p.join(homedir, '.quilltap');
  }
}

/**
 * Decide the instance root. First match wins:
 *
 * 1. both `dataDir` and `instance`: an error;
 * 2. `dataDir`, expanded and made absolute;
 * 3. `instance`, from the registry;
 * 4. with `explicit-only`, nothing else will do: an error;
 * 5. `QUILLTAP_DATA_DIR`, outside Docker only (the server ignores it there);
 * 6. with `all`, the registered default, unless its lookup fails or its
 *    folder is gone (then `unusableDefault` says why, and this falls through);
 * 7. the platform default: `/app/quilltap` in Docker, else `platformAppDir`.
 */
export function resolveInstanceRoot(req: ResolveInstanceRootRequest): InstanceRoot {
  const p = pathFor(req.platform);
  const absolute = (raw: string): string => p.resolve(expandHome(raw, req.homedir));
  const answer = (
    root: string,
    source: InstanceRootSource,
    instance: RegisteredInstance | null = null,
  ): InstanceRoot => ({ root, dataDir: p.join(root, 'data'), source, instance });

  if (req.dataDir && req.instance) {
    throw new InstanceRootError('both-flags', 'Specify either --instance or --data-dir, not both.');
  }
  if (req.dataDir) {
    return answer(absolute(req.dataDir), 'data-dir-flag');
  }
  if (req.instance) {
    const found = req.lookupInstance(req.instance);
    return answer(absolute(found.path), 'instance-flag', found);
  }
  if (req.fallbacks === 'explicit-only') {
    throw new InstanceRootError('no-target', 'Name an instance with --instance <name> or --data-dir <path>.');
  }

  const fromEnv = req.env.QUILLTAP_DATA_DIR;
  if (fromEnv && !req.inDocker) {
    return answer(absolute(fromEnv), 'environment');
  }

  let unusableDefault: InstanceRoot['unusableDefault'];
  if (req.fallbacks === 'all') {
    const name = req.defaultInstanceName();
    if (name) {
      try {
        const found = req.lookupInstance(name);
        const root = absolute(found.path);
        if (req.folderExists(root)) {
          return answer(root, 'registered-default', found);
        }
        unusableDefault = { name, reason: `its folder ${root} does not exist` };
      } catch (err) {
        unusableDefault = { name, reason: getErrorMessage(err, 'the registry could not be read') };
      }
    }
  }

  const fallback = answer(
    req.inDocker ? DOCKER_INSTANCE_ROOT : platformAppDir(req.platform, req.env, req.homedir),
    'platform-default',
  );
  return unusableDefault ? { ...fallback, unusableDefault } : fallback;
}
