/**
 * Runs the re-encrypt-API-keys migration by hand, outside the migration chain
 * (migrations/scripts/reencrypt-api-keys.ts, which the chain runs on its own).
 *
 * Usage: npx tsx scripts/reencrypt-api-keys.ts [--old-user-id <uuid>]
 *
 * `--old-user-id` is printed and nothing more: the migration finds the old
 * user id itself, from the instance's `files/users/` directory.
 *
 * This lived at the bottom of the migration as an `if (require.main ===
 * module)` block until the 5.0 port's V5: the server now loads migrations as
 * ES modules (Vite's runner, the Rolldown bundle), where `module` does not
 * exist, so a file the server loads may not test it.
 */

import { reencryptApiKeysMigration } from '../migrations/scripts/reencrypt-api-keys';

const args = process.argv.slice(2);
const oldUserIdIndex = args.indexOf('--old-user-id');
const specifiedOldUserId = oldUserIdIndex !== -1 ? args[oldUserIdIndex + 1] : null;

console.log('=== Re-encrypt API Keys Migration ===\n');

if (specifiedOldUserId) {
  console.log(`Using specified old user ID: ${specifiedOldUserId}`);
}

(async () => {
  try {
    const shouldRun = await reencryptApiKeysMigration.shouldRun();
    if (!shouldRun) {
      console.log('Migration does not need to run (no broken API keys found).');
      process.exit(0);
    }

    const result = await reencryptApiKeysMigration.run();
    console.log('\nResult:', result);
    process.exit(result.success ? 0 : 1);
  } catch (error) {
    console.error('Migration failed:', error);
    process.exit(1);
  }
})();
