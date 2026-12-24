/**
 * The environment `scripts/stage-standalone.mjs` gives its production install
 * (#862).
 *
 * npm refuses an `allow-scripts` setting that reaches a project's own install
 * from the environment (`EALLOWSCRIPTS`), and `npm run build:standalone` can
 * hand a person's `.npmrc` setting down that way. The install is run without
 * it, and with everything else as it was.
 */

import { spawnSync } from 'child_process'
import path from 'path'
import { pathToFileURL } from 'url'

import { REPO_ROOT } from '../../helpers/source-tree'

function stagedInstallEnv(env: Record<string, string>): { env: Record<string, string>; dropped: string[] } {
  const treeModule = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'standalone-tree.mjs')).href
  const program = `
    import { stagedInstallEnv } from ${JSON.stringify(treeModule)}
    process.stdout.write(JSON.stringify(stagedInstallEnv(${JSON.stringify(env)})))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return JSON.parse(result.stdout)
}

describe('stagedInstallEnv', () => {
  it('drops the allow-scripts setting, however it is spelled, and keeps the rest', () => {
    const { env, dropped } = stagedInstallEnv({
      PATH: '/usr/bin',
      npm_config_allow_scripts: 'node-pty',
      NPM_CONFIG_ALLOW_SCRIPTS: 'esbuild',
      'npm_config_allow-scripts': 'sharp',
      npm_config_registry: 'https://registry.example.test/',
      npm_config_ignore_scripts: 'false',
      npm_config_allow_scripts_pin: 'true',
    })

    expect(dropped.sort()).toEqual(['NPM_CONFIG_ALLOW_SCRIPTS', 'npm_config_allow-scripts', 'npm_config_allow_scripts'])
    expect(env).toEqual({
      PATH: '/usr/bin',
      npm_config_registry: 'https://registry.example.test/',
      npm_config_ignore_scripts: 'false',
      npm_config_allow_scripts_pin: 'true',
    })
  })

  it('changes nothing when the setting is not there', () => {
    const given = { PATH: '/usr/bin', npm_config_registry: 'https://registry.example.test/' }
    expect(stagedInstallEnv(given)).toEqual({ env: given, dropped: [] })
  })
})
