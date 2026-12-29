/**
 * A key row is created in one place, `lib/api-keys/`, under the key store's
 * lock. An import that wrote its own rows compared providers its own way, read
 * the stored keys leniently and did not wait for the setup wizard's store.
 */

import { defineFence } from '../../../helpers/fence'

defineFence({
  name: 'an API key is created by the key store',
  door: 'store one key with `storeApiKey` (`lib/api-keys/store-key.ts`) and a file of them with `importApiKeys` (`lib/api-keys/import-keys.ts`)',
  roots: ['lib', 'server', 'migrations'],
  sees: ['server/routes/v1/api-keys/route.ts', 'lib/backup/restore/restore.ts', 'lib/database/repositories/connection-profiles.repository.ts'],
  find: [/(?:\.|\[['"])createApiKey\b/g, /\bwriteNewKey\b/g],
  allowed: {
    'lib/api-keys/store-key.ts': 'the store: the lock, the comparison and the write',
    'lib/api-keys/import-keys.ts': 'the import, which holds the lock of the store round all its writes',
  },
  catches: [
    'await repos.connections.createApiKey({ provider, label, key_value, isActive: true })',
    "const create = repos.connections['createApiKey']",
    "import { writeNewKey } from '@/lib/api-keys/store-key'",
  ],
  passes: [
    "const { key } = await storeApiKey({ provider, label, apiKey })",
    "await createApiKey(provider.id, label, plan.key)",
    '// createApiKey is a repository method',
  ],
})
