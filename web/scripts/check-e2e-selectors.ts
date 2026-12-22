/**
 * check-e2e-selectors — an end-to-end spec finds elements by role, accessible
 * name or catalogued theme hook, never by markup only one framework writes
 * (5.0 port, spec 2 §5.9). The rules are in `lib/e2e-selectors.ts`.
 *
 * Run alone with `npx tsx web/scripts/check-e2e-selectors.ts`; `npm run lint`
 * runs it with the other Angular gates (`npm run lint:web`). `--e2e-root
 * <dir>` reads that folder in place of `web/e2e/` (the self-test's door).
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { e2eSelectorFindings } from './lib/e2e-selectors'
import { e2eFiles, reportFindings } from './lib/files'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const files = e2eFiles(REPO_ROOT)
reportFindings('check-e2e-selectors', e2eSelectorFindings(files), `${files.length} end-to-end file(s); every selector is a role, an accessible name or a catalogued hook.`, [
  'The same spec runs against both UIs, so it selects by role, accessible name or a hook in lib/themes/hooks/ (web/e2e/README.md, "Finding things").',
  'If something cannot be found that way in one UI, that is a finding to report, not a reason to add markup.',
])
