#!/usr/bin/env node
/**
 * Repo-wide guard: every dialog is a `BaseModal` (refactor 4.13, "One modal
 * shell"; #171).
 *
 * Fifty-odd dialogs used to hand-spell their own overlay — `useId` +
 * `useDialogFocus` + `useEscapeKey` + overlay markup — and disagreed on every
 * point the accessibility rule left to the author: whether to portal to
 * `document.body` (32 painted under the workspace toolbar, because
 * `.qt-workspace` is `isolation: isolate`), whether Escape closes only the
 * topmost dialog, whether a child dialog counts as "outside" its parent (#171),
 * the z-index, the busy guard. The shell now owns all of it, and this script
 * keeps a new hand-built overlay from growing back.
 *
 * RULE. A `.tsx` file under `app/` or `components/` that contains
 * `qt-dialog-overlay` or `fixed inset-0` fails unless it imports `BaseModal`
 * (directly, or through a named variant such as `WizardModal`) or is on the
 * allowlist below. The allowlist is the only exception, and each entry says
 * why it is not a dialog the shell should own.
 *
 * SECOND RULE (refactor 4.17, "A dialog keeps typed work"; #516). A file under
 * `app/` or `components/` that renders `<BaseModal` (or `<WizardModal`) and
 * holds an `<input`, `<textarea`, `<select` or a `…Editor` element must pass a
 * `dirty` prop to every such modal: the draft against its opening value, or
 * `dirty={false}` for a modal whose inputs hold nothing worth guarding (a
 * picker, a search). Files that failed when the rule arrived are listed in
 * `MODAL_DRAFT_BASELINE`; an entry that now passes fails as stale, so the list
 * only shrinks.
 *
 * Run standalone with `node scripts/check-modal-shell.mjs`; `npm run lint` runs
 * it alongside the other repo-wide guards.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Files allowed to draw a full-screen overlay without the shell. */
export const MODAL_SHELL_ALLOWLIST = new Map([
  ['components/ui/BaseModal.tsx', 'the shell itself'],
  ['components/startup/instance-lock-gate.tsx', 'startup gate: renders before providers exist, outside the workspace'],
  ['components/startup/version-guard-gate.tsx', 'startup gate: renders before providers exist, outside the workspace'],
  ['components/images/FullScreenImageViewer.tsx', 'lightbox, a different shell'],
  ['components/chat/ImageModal.tsx', 'lightbox, to fold into FullScreenImageViewer'],
  ['components/images/image-detail/ImageDetailModal.tsx', 'lightbox, to fold into FullScreenImageViewer'],
  ['components/theme-specimens/specimens/pages.tsx', 'specimen gallery: draws the dialog hooks inside a contained stage, never opens one'],
])

const OVERLAY = /qt-dialog-overlay|fixed inset-0/
const USES_SHELL = /import[^;]*\b(BaseModal|WizardModal)\b[^;]*from\s+['"][^'"]+['"]/

export function findViolations(files, read) {
  const violations = []
  for (const file of files) {
    if (MODAL_SHELL_ALLOWLIST.has(file)) continue
    const source = read(file)
    if (!OVERLAY.test(source)) continue
    if (USES_SHELL.test(source)) continue
    const lines = source.split('\n')
    const line = lines.findIndex((l) => OVERLAY.test(l)) + 1
    violations.push({ file, line })
  }
  return violations
}

/** The shells themselves: they forward `dirty`, they do not hold a draft. */
const DRAFT_RULE_SHELLS = new Set(['components/ui/BaseModal.tsx', 'components/ui/WizardModal.tsx'])

/**
 * Files that rendered an input-bearing modal without `dirty` when the rule
 * arrived (2026-12-07). Each converts by passing `dirty` (its draft against
 * its opening value, or `false`); then its entry must go. The list only
 * shrinks: an entry that passes, or names a file that no longer exists or no
 * longer renders an input-bearing modal, fails as stale.
 */
export const MODAL_DRAFT_BASELINE = new Set([
  'app/aurora/AuroraView.tsx',
  'app/aurora/[id]/cards/MetadataCard.tsx',
  'app/aurora/[id]/components/ExternalPromptDialog.tsx',
  'app/aurora/[id]/components/ReverseUserDialog.tsx',
  'app/photos/PhotosView.tsx',
  'app/prospero/[id]/components/FilesCard.tsx',
  'app/salon/[id]/components/DocumentPickerModal.tsx',
  'app/salon/[id]/components/SaveImageDialog.tsx',
  'app/scriptorium/components/CreateDocumentStoreDialog.tsx',
  'app/scriptorium/components/EditDocumentStoreDialog.tsx',
  'components/atlas/AtlasLoreWizard.tsx',
  'components/atlas/atlas-entry-editor.tsx',
  'components/brahma-console/ConsoleContextDialog.tsx',
  'components/character-delete-dialog.tsx',
  'components/characters/ai-wizard/steps/DescriptionSourceStep.tsx',
  'components/characters/optimizer/CharacterOptimizerModal.tsx',
  'components/characters/progressions/ProgressionEditorModal.tsx',
  'components/chat/AddCharacterDialog.tsx',
  'components/chat/BulkCharacterReplaceModal.tsx',
  'components/chat/ChatProjectModal.tsx',
  'components/chat/ChatRenameModal.tsx',
  'components/chat/CustomToolInterventionDialog.tsx',
  'components/chat/CustomToolRunDialog.tsx',
  'components/chat/LLMLogViewerModal.tsx',
  'components/chat/MergeConversationModal.tsx',
  'components/chat/RunToolModal.tsx',
  'components/chat/SelectLLMProfileDialog.tsx',
  'components/chat/StandaloneGenerateImageDialog.tsx',
  'components/custom-tools/WorkbenchEditor.tsx',
  'components/disguises/CopyFromCharacterDialog.tsx',
  'components/disguises/disguise-editor.tsx',
  'components/document-browser/DocumentFileDialogs.tsx',
  'components/images/image-generation-dialog.tsx',
  'components/images/image-upload-dialog.tsx',
  'components/import/import-wizard.tsx',
  'components/inventory/inventory-item-editor.tsx',
  'components/inventory/inventory-reference-picker.tsx',
  'components/item-browser/DestinationPickerDialog.tsx',
  'components/item-browser/ItemControlDialogShell.tsx',
  'components/memory/maintenance-dialog.tsx',
  'components/memory/memory-editor.tsx',
  'components/memory/memory-list.tsx',
  'components/new-chat/EditEnclaveModal.tsx',
  'components/prompt-dialog.tsx',
  'components/scenario-builder/SaveScenarioDialog.tsx',
  'components/scenario-builder/ScenarioBuilderDialog.tsx',
  'components/scenario/ScenarioBrowserDialog.tsx',
  'components/scenarios/ScenarioEditorModal.tsx',
  'components/search/search-dialog.tsx',
  'components/settings/api-keys/ApiKeyModal.tsx',
  'components/settings/api-keys/ExportKeysDialog.tsx',
  'components/settings/api-keys/ImportKeysDialog.tsx',
  'components/settings/connection-profiles/ModelManagerModal.tsx',
  'components/settings/embedding-profiles/ProfileModal.tsx',
  'components/settings/plugins/PluginConfigModal.tsx',
  'components/settings/roleplay-templates/index.tsx',
  'components/state/StateEditorModal.tsx',
  'components/theme-editor/DraftDialogs.tsx',
  'components/theme-editor/PrimitivesPanel.tsx',
  'components/theme-editor/assets/FontsSection.tsx',
  'components/theme-editor/assets/IconsSection.tsx',
  'components/theme-editor/assets/shared.tsx',
  'components/theme-editor/calliope/CalliopePanel.tsx',
  'components/tools/backup-dialog.tsx',
  'components/tools/delete-data-card.tsx',
  'components/tools/restore/RestoreDialog.tsx',
  'components/ui/MemoryCascadeDialog.tsx',
  'components/wardrobe/ImportFromInstructionsModal.tsx',
  'components/wardrobe/image-prompt-optimizer-modal.tsx',
  'components/wardrobe/import-from-image-modal.tsx',
  'components/wardrobe/wardrobe-reference-picker.tsx',
])

const MODAL_TAG = /<(BaseModal|WizardModal)\b/g
const DRAFT_INPUT = /<(input|textarea|select)\b|<[A-Z][A-Za-z0-9]*Editor\b/

/**
 * The attribute text of the JSX opening tag starting at `start` (the `<`),
 * with the contents of every `{…}` expression, string and comment removed, so
 * only the prop names at the top level of the tag remain.
 */
function openingTagProps(source, start) {
  let depth = 0
  let quote = null
  let out = ''
  for (let i = start; i < source.length; i++) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    // Comments between props (`// Wide enough…`) can hold an apostrophe.
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i)
      i = end === -1 ? source.length : end
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? source.length : end + 1
      continue
    }
    if (depth > 0) {
      if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (ch === '"' || ch === "'" || ch === '`') quote = ch
      continue
    }
    if (ch === '{') {
      depth = 1
      out += ' '
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '>') return out
    out += ch
  }
  return out
}

/**
 * Every input-bearing modal tag in `source` that passes no `dirty` prop, by
 * line. A file that renders no modal, or holds no input, has none.
 */
function modalTagsWithoutDirty(source) {
  if (!DRAFT_INPUT.test(source)) return []
  const missing = []
  for (const match of source.matchAll(MODAL_TAG)) {
    const props = openingTagProps(source, match.index)
    if (/(^|\s)dirty(\s|=|\/|$)/.test(props)) continue
    missing.push(source.slice(0, match.index).split('\n').length)
  }
  return missing
}

/**
 * The draft rule, pure: `files` are repo-relative `.tsx` paths, `read` returns
 * a file's source. Returns the modals missing `dirty` outside the baseline,
 * and the baseline entries that are stale.
 */
export function findDraftViolations(files, read, baseline = MODAL_DRAFT_BASELINE) {
  const violations = []
  const stale = []
  const seen = new Set()
  for (const file of files) {
    if (DRAFT_RULE_SHELLS.has(file)) continue
    const lines = modalTagsWithoutDirty(read(file))
    if (baseline.has(file)) {
      seen.add(file)
      if (lines.length === 0) stale.push(file)
      continue
    }
    for (const line of lines) violations.push({ file, line })
  }
  for (const file of baseline) {
    if (!seen.has(file)) stale.push(file)
  }
  return { violations, stale }
}

function main() {
  // Tracked files plus new ones not yet added, minus any deleted in the working
  // tree: the gate judges what is on disk, before as well as after staging.
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'app/*.tsx', 'components/*.tsx'],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  )
    .split('\n')
    .filter((file) => file && existsSync(path.join(REPO_ROOT, file)))

  const violations = findViolations(files, (file) => readFileSync(path.join(REPO_ROOT, file), 'utf8'))

  if (violations.length > 0) {
    console.error('Hand-built dialog overlays found. A modal is a BaseModal (components/ui/BaseModal.tsx)')
    console.error('or a named variant of it (WizardModal); the shell owns the portal, focus, Escape')
    console.error('stacking, the backdrop and the z-index. Not a dialog? Add it to MODAL_SHELL_ALLOWLIST')
    console.error('in scripts/check-modal-shell.mjs with the reason.\n')
    for (const { file, line } of violations) console.error(`  ${file}:${line}`)
    process.exit(1)
  }
  const draft = findDraftViolations(files, (file) => readFileSync(path.join(REPO_ROOT, file), 'utf8'))
  if (draft.violations.length > 0 || draft.stale.length > 0) {
    if (draft.violations.length > 0) {
      console.error('Modals with inputs that do not say whether they hold typed work (#516). Pass `dirty`')
      console.error('to the BaseModal: the draft against what the dialog opened with (jsonEqual or')
      console.error("useDraft's own `dirty`), or `dirty={false}` when its inputs hold nothing worth keeping.\n")
      for (const { file, line } of draft.violations) console.error(`  ${file}:${line}`)
    }
    if (draft.stale.length > 0) {
      if (draft.violations.length > 0) console.error('')
      console.error('Stale MODAL_DRAFT_BASELINE entries in scripts/check-modal-shell.mjs: these files now pass')
      console.error('(or are gone). Remove them; the list only shrinks.\n')
      for (const file of draft.stale) console.error(`  ${file}`)
    }
    process.exit(1)
  }
  console.log(
    `check-modal-shell: ${files.length} files, every dialog on the shell; ${MODAL_DRAFT_BASELINE.size} modal drafts left to guard.`,
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
