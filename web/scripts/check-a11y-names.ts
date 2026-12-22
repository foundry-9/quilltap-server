/**
 * check-a11y-names — no unnamed form control, button or dialog in an Angular
 * template (5.0 port, spec 2 §5.8). The rules are in `lib/a11y-names.ts`.
 *
 * Run alone with `npx tsx web/scripts/check-a11y-names.ts`; `npm run lint`
 * runs it with the other Angular gates (`npm run lint:web`). `--web-root
 * <dir>` reads that folder in place of `web/src/` (the self-test's door).
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { a11yNameFindings } from './lib/a11y-names'
import { reportFindings, webSourceFiles } from './lib/files'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const files = webSourceFiles(REPO_ROOT)
reportFindings('check-a11y-names', a11yNameFindings(files), `${files.length} Angular file(s); every form control, button and dialog in a template is named.`, [
  'A screen reader announces these as "button" or "edit text" and nothing more.',
])
