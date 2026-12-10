/**
 * No plugin module loads in the server process until start-up has run its
 * database migrations (`startupState.areStartupMigrationsPending()`, read by
 * the plugin loader and the job processor). Start-up (`register()` in
 * `instrumentation.ts`) sets the flag and clears it; hold where it does both:
 *
 *  - set before the locked-mode return, so a start that waits for the
 *    passphrase holds plugin loads until the run after the unlock;
 *  - cleared after the migrations run, before the plugin update phase and
 *    the plugin load.
 */

import { readFileSync } from 'fs'
import { join } from 'path'

describe('instrumentation: the start-up migrations gate', () => {
  const source = readFileSync(join(__dirname, '../../../../instrumentation.ts'), 'utf8')
  const registerAt = source.indexOf('export async function register()')
  const body = source.slice(registerAt)

  function at(needle: string): number {
    const index = body.indexOf(needle)
    expect(index).toBeGreaterThan(-1)
    return index
  }

  it('is set exactly once, before the locked-mode return', () => {
    expect(registerAt).toBeGreaterThan(-1)
    const pending = at('startupState.markStartupMigrationsPending()')
    const lockedCheck = at('if (startupState.isLockedMode()) {')
    const lockedReturn = body.indexOf('return;', lockedCheck)

    expect(body.split('markStartupMigrationsPending(').length - 1).toBe(1)
    expect(pending).toBeLessThan(lockedCheck)
    expect(lockedReturn).toBeGreaterThan(lockedCheck)
  })

  it('is cleared exactly once, after the migrations and before the plugin phases', () => {
    const migrations = at('await migrationRunner.runMigrations()')
    const settled = at('startupState.markStartupMigrationsSettled()')
    const pluginUpdates = at("startupState.setPhase('plugin-updates')")
    const pluginLoad = at("startupState.setPhase('plugins')")
    const firstPluginLoadCall = at('initializePlugins')

    expect(body.split('markStartupMigrationsSettled(').length - 1).toBe(1)
    expect(settled).toBeGreaterThan(migrations)
    expect(settled).toBeLessThan(pluginUpdates)
    expect(settled).toBeLessThan(pluginLoad)
    expect(settled).toBeLessThan(firstPluginLoadCall)
  })
})
