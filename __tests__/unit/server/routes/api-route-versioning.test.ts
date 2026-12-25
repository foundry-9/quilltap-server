import { describe, expect, it } from '@jest/globals'
import { listSourceFiles } from '../../../helpers/source-tree'

const allowedLegacyRoutes = new Set([
  'health/route.ts',
  'plugin-routes/[...path]/route.ts',
  'themes/assets/[...path]/route.ts',
  'themes/fonts/[...path]/route.ts',
])

function collectRouteFiles(): string[] {
  return listSourceFiles({ roots: ['server/routes'], extensions: ['.ts'] })
    .filter((rel) => rel.endsWith('/route.ts'))
    .map((rel) => rel.slice('server/routes/'.length))
}

describe('API route versioning conventions', () => {
  it('keeps route handlers on /api/v{version}/{entityname} with explicit legacy exceptions', () => {
    const routeFiles = collectRouteFiles()

    for (const routeFile of routeFiles) {
      const versionedMatch = routeFile.match(/^v\d+\/(.+)\/route\.ts$/)
      if (versionedMatch) {
        const versionedRoutePath = versionedMatch[1]
        const [entityName] = versionedRoutePath.split('/')

        expect(entityName).toBeDefined()
        // The first segment after the version should be a stable entity namespace.
        expect(entityName).toMatch(/^[a-z0-9-]+$/)
        continue
      }

      expect(allowedLegacyRoutes.has(routeFile)).toBe(true)
    }
  })
})