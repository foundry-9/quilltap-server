/**
 * check-modal-shell — every Angular dialog is `qt-modal` or `qt-wizard-modal`
 * (5.0 port, spec 2 §5.6 and §5.8). The three rules, and the allowlists, are
 * in `lib/modal-shell.ts`; the React form is `scripts/check-modal-shell.mjs`.
 *
 * Run alone with `npx tsx web/scripts/check-modal-shell.ts`; `npm run lint`
 * runs it with the other Angular gates (`npm run lint:web`). `--web-root
 * <dir>` reads that folder in place of `web/src/` (the self-test's door).
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { reportFindings, webRootArgument, webSourceFiles } from './lib/files'
import { modalShellFindings } from './lib/modal-shell'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const files = webSourceFiles(REPO_ROOT)
// A planted folder is judged with empty allowlists: the real ones name real files.
const findings = webRootArgument() === null ? modalShellFindings(files) : modalShellFindings(files, { overlayAllowlist: new Map(), bodyAllowlist: new Map() })
reportFindings('check-modal-shell (Angular)', findings, `${files.length} Angular file(s); no hand-built overlay, every modal with inputs binds dirty, nothing names document.body.`, [
  'A dialog is the shell (spec 2 §5.6; "Accessibility and modals" in docs/developer/rules/frontend.md).',
])
