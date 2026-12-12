/**
 * The one instance resolver (lib/paths/instance-root.ts), shared by the
 * server and the npm CLI: the seven steps in order, the three fallback modes,
 * Docker and the three platforms. Everything about the process is an
 * argument, so nothing here touches the real registry, home folder or
 * environment.
 *
 * @jest-environment node
 */

import path from 'path'
import {
  DOCKER_INSTANCE_ROOT,
  InstanceRootError,
  expandHome,
  platformAppDir,
  resolveInstanceRoot,
  type InstanceFallbacks,
  type RegisteredInstance,
  type ResolveInstanceRootRequest,
} from '@/lib/paths/instance-root'

const HOME = '/home/tester'

const REGISTRY: Record<string, RegisteredInstance> = {
  alpha: { name: 'Alpha', path: '/srv/alpha', passphrase: 'alpha-secret' },
  beta: { name: 'Beta', path: '~/beta' },
  gone: { name: 'Gone', path: '/srv/gone' },
}
const EXISTING = new Set(['/srv/alpha', `${HOME}/beta`])

function request(over: Partial<ResolveInstanceRootRequest> = {}): ResolveInstanceRootRequest {
  return {
    fallbacks: 'all',
    env: {},
    homedir: HOME,
    platform: 'linux',
    inDocker: false,
    lookupInstance(name) {
      const found = REGISTRY[name.toLowerCase()]
      if (!found) throw new Error(`Unknown instance "${name}".`)
      return found
    },
    defaultInstanceName: () => null,
    folderExists: (p) => EXISTING.has(p),
    ...over,
  }
}

describe('resolveInstanceRoot: the steps, first match wins', () => {
  const ENV = { QUILLTAP_DATA_DIR: '/from/env' }
  const withDefault = (name: string) => ({ defaultInstanceName: () => name })

  it.each<[string, Partial<ResolveInstanceRootRequest>, string, string, string | null]>([
    // [label, request, root, source, instance name]
    ['2: --data-dir beats the environment and the default', { dataDir: '/flag', env: ENV, ...withDefault('alpha') }, '/flag', 'data-dir-flag', null],
    ['2: --data-dir has its ~ expanded', { dataDir: '~/qt' }, `${HOME}/qt`, 'data-dir-flag', null],
    ['2: --data-dir is made absolute', { dataDir: 'relative/qt' }, path.posix.resolve('relative/qt'), 'data-dir-flag', null],
    ['3: --instance beats the environment and the default', { instance: 'Alpha', env: ENV, ...withDefault('beta') }, '/srv/alpha', 'instance-flag', 'Alpha'],
    ['3: --instance has its registered ~ expanded', { instance: 'beta' }, `${HOME}/beta`, 'instance-flag', 'Beta'],
    ['3: --instance is taken even when its folder is missing', { instance: 'gone' }, '/srv/gone', 'instance-flag', 'Gone'],
    ['5: QUILLTAP_DATA_DIR beats the default', { env: ENV, ...withDefault('alpha') }, '/from/env', 'environment', null],
    ['5: QUILLTAP_DATA_DIR has its ~ expanded (#506)', { env: { QUILLTAP_DATA_DIR: '~/Quilltap/Sandbox' } }, `${HOME}/Quilltap/Sandbox`, 'environment', null],
    ['5: an empty QUILLTAP_DATA_DIR is not set', { env: { QUILLTAP_DATA_DIR: '' } }, `${HOME}/.quilltap`, 'platform-default', null],
    ['6: the registered default', withDefault('alpha'), '/srv/alpha', 'registered-default', 'Alpha'],
    ['7: the platform default', {}, `${HOME}/.quilltap`, 'platform-default', null],
  ])('%s', (_label, over, root, source, instanceName) => {
    const resolved = resolveInstanceRoot(request(over))
    expect(resolved.root).toBe(root)
    expect(resolved.dataDir).toBe(path.posix.join(root, 'data'))
    expect(resolved.source).toBe(source)
    expect(resolved.instance?.name ?? null).toBe(instanceName)
    expect(resolved.unusableDefault).toBeUndefined()
  })

  it('1: both --data-dir and --instance is an error', () => {
    expect(() => resolveInstanceRoot(request({ dataDir: '/flag', instance: 'Alpha' })))
      .toThrow(new InstanceRootError('both-flags', 'Specify either --instance or --data-dir, not both.'))
    try {
      resolveInstanceRoot(request({ dataDir: '/flag', instance: 'Alpha' }))
    } catch (err) {
      expect(err).toBeInstanceOf(InstanceRootError)
      expect((err as InstanceRootError).code).toBe('both-flags')
    }
  })

  it('3: an unknown --instance throws the lookup\'s own error', () => {
    expect(() => resolveInstanceRoot(request({ instance: 'Nobody' }))).toThrow('Unknown instance "Nobody".')
  })

  it('6: a default whose lookup throws falls through and says why', () => {
    const resolved = resolveInstanceRoot(request(withDefault('Ghost')))
    expect(resolved.source).toBe('platform-default')
    expect(resolved.root).toBe(`${HOME}/.quilltap`)
    expect(resolved.instance).toBeNull()
    expect(resolved.unusableDefault).toEqual({ name: 'Ghost', reason: 'Unknown instance "Ghost".' })
  })

  it('6: a default whose folder is gone falls through and says why', () => {
    const resolved = resolveInstanceRoot(request(withDefault('gone')))
    expect(resolved.source).toBe('platform-default')
    expect(resolved.unusableDefault).toEqual({ name: 'gone', reason: 'its folder /srv/gone does not exist' })
  })

  it('6: the folder check is asked of the default only', () => {
    const folderExists = jest.fn(() => true)
    resolveInstanceRoot(request({ instance: 'Alpha', folderExists }))
    resolveInstanceRoot(request({ dataDir: '/flag', folderExists }))
    resolveInstanceRoot(request({ env: { QUILLTAP_DATA_DIR: '/x' }, folderExists }))
    expect(folderExists).not.toHaveBeenCalled()
  })
})

describe('resolveInstanceRoot: the fallback modes', () => {
  const lookups = () => {
    const defaultInstanceName = jest.fn(() => 'alpha')
    return { defaultInstanceName }
  }

  it.each<[InstanceFallbacks, string, string]>([
    ['all', '/srv/alpha', 'registered-default'],
    ['no-registered-default', `${HOME}/.quilltap`, 'platform-default'],
  ])('%s, with nothing named', (fallbacks, root, source) => {
    const { defaultInstanceName } = lookups()
    const resolved = resolveInstanceRoot(request({ fallbacks, defaultInstanceName }))
    expect(resolved.root).toBe(root)
    expect(resolved.source).toBe(source)
    expect(defaultInstanceName).toHaveBeenCalledTimes(fallbacks === 'all' ? 1 : 0)
  })

  it('no-registered-default still takes QUILLTAP_DATA_DIR', () => {
    const resolved = resolveInstanceRoot(request({ fallbacks: 'no-registered-default', env: { QUILLTAP_DATA_DIR: '~/env' } }))
    expect(resolved).toMatchObject({ root: `${HOME}/env`, source: 'environment' })
  })

  it('no-registered-default never reports an unusable default', () => {
    const resolved = resolveInstanceRoot(request({ fallbacks: 'no-registered-default', defaultInstanceName: () => 'Ghost' }))
    expect(resolved.unusableDefault).toBeUndefined()
  })

  it('4: explicit-only with neither flag is an error, whatever the environment and the default say', () => {
    const { defaultInstanceName } = lookups()
    let thrown: unknown
    try {
      resolveInstanceRoot(request({ fallbacks: 'explicit-only', env: { QUILLTAP_DATA_DIR: '/from/env' }, defaultInstanceName }))
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(InstanceRootError)
    expect((thrown as InstanceRootError).code).toBe('no-target')
    expect(defaultInstanceName).not.toHaveBeenCalled()
  })

  it.each<[Partial<ResolveInstanceRootRequest>, string]>([
    [{ dataDir: '~/kept' }, `${HOME}/kept`],
    [{ instance: 'alpha' }, '/srv/alpha'],
  ])('explicit-only takes a flag', (over, root) => {
    expect(resolveInstanceRoot(request({ fallbacks: 'explicit-only', ...over })).root).toBe(root)
  })
})

describe('resolveInstanceRoot: inside the Docker image', () => {
  const docker = { inDocker: true, env: { QUILLTAP_DATA_DIR: '/elsewhere' } }

  it('ignores QUILLTAP_DATA_DIR, as the server does, and uses /app/quilltap', () => {
    const resolved = resolveInstanceRoot(request(docker))
    expect(resolved).toMatchObject({ root: DOCKER_INSTANCE_ROOT, dataDir: '/app/quilltap/data', source: 'platform-default' })
  })

  it('still takes the registered default, then the flags, over /app/quilltap', () => {
    expect(resolveInstanceRoot(request({ ...docker, defaultInstanceName: () => 'alpha' })).root).toBe('/srv/alpha')
    expect(resolveInstanceRoot(request({ ...docker, dataDir: '/flag' })).root).toBe('/flag')
    expect(resolveInstanceRoot(request({ ...docker, instance: 'alpha' })).root).toBe('/srv/alpha')
  })

  it('/app/quilltap is the Docker default on any platform', () => {
    expect(resolveInstanceRoot(request({ inDocker: true, platform: 'darwin' })).root).toBe(DOCKER_INSTANCE_ROOT)
  })
})

describe('platformAppDir and the platform default, per platform', () => {
  it.each<[NodeJS.Platform, Record<string, string>, string, string]>([
    ['darwin', {}, '/Users/tester', '/Users/tester/Library/Application Support/Quilltap'],
    ['linux', {}, HOME, `${HOME}/.quilltap`],
    ['freebsd', {}, HOME, `${HOME}/.quilltap`],
    ['win32', { APPDATA: 'C:\\Users\\tester\\AppData\\Roaming' }, 'C:\\Users\\tester', 'C:\\Users\\tester\\AppData\\Roaming\\Quilltap'],
    ['win32', {}, 'C:\\Users\\tester', 'C:\\Users\\tester\\AppData\\Roaming\\Quilltap'],
  ])('%s %j', (platform, env, homedir, expected) => {
    expect(platformAppDir(platform, env, homedir)).toBe(expected)
    const resolved = resolveInstanceRoot(request({ platform, env, homedir }))
    expect(resolved.root).toBe(expected)
    expect(resolved.source).toBe('platform-default')
  })

  it('the Windows answer uses Windows separators for its data folder', () => {
    const resolved = resolveInstanceRoot(request({ platform: 'win32', env: { APPDATA: 'D:\\Roaming' }, homedir: 'C:\\Users\\tester' }))
    expect(resolved.dataDir).toBe('D:\\Roaming\\Quilltap\\data')
  })
})

describe('expandHome', () => {
  it.each<[string, string]>([
    ['~/x/y', `${HOME}/x/y`],
    ['~', HOME],
    ['/abs/~/x', '/abs/~/x'],
    ['rel/x', 'rel/x'],
  ])('%s', (input, expected) => {
    expect(expandHome(input, HOME)).toBe(expected)
  })
})
