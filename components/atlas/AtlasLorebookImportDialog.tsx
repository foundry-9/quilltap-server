'use client'

/**
 * The lorebook import — a SillyTavern World Info file (or a character book,
 * or a whole card carrying one) filed as Atlas entries in the tier being
 * browsed, or the lorebook a character's own imported card carried, filed in
 * that character's tier.
 *
 * A file is read and mapped in the browser with the same code the server
 * imports with (`lib/sillytavern/lorebook.ts`), so the preview says what will
 * be filed, what will be left out and what SillyTavern behaviour will not
 * come along, before anything is written. The server reads the file again and
 * files it in one write (`?action=import-lorebook`).
 *
 * @module components/atlas/AtlasLorebookImportDialog
 */

import { useMemo, useRef, useState } from 'react'
import BaseModal from '@/components/ui/BaseModal'
import { showSuccessToast } from '@/lib/toast'
import type { AtlasContainer } from '@/lib/atlas/container'
import { useAtlasMutations } from '@/lib/hooks/use-atlas'
import {
  LorebookFormatError,
  lorebookFolderName,
  parseLorebook,
  planLorebookImport,
  type CardLorebookSummary,
  type LorebookImportLosses,
  type LorebookImportResult,
  type LorebookSkip,
  type ParsedLorebook,
} from '@/lib/sillytavern/lorebook'
import { describeAtlasRefusal } from './hooks/useAtlasEntryActions'

export type AtlasLorebookImportSource =
  | { kind: 'file' }
  | { kind: 'card'; characterId: string; summary: CardLorebookSummary }

export interface AtlasLorebookImportDialogProps {
  container: AtlasContainer
  containerLabel: string
  source: AtlasLorebookImportSource
  /** The names already in the tier, for the preview's "already filed". */
  existingNames: readonly string[]
  /** The folder being browsed; a book's own folder goes inside it. */
  baseFolder: string
  onClose: () => void
}

interface ChosenFile {
  fileName: string
  raw: unknown
  book: ParsedLorebook
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/** The plain-spoken account of what SillyTavern behaviour does not come along. */
function lossLines(losses: LorebookImportLosses): string[] {
  const lines: string[] = []
  if (losses.secondaryKeys > 0) {
    lines.push(`${plural(losses.secondaryKeys, 'entry', 'entries')} had secondary keys. Those conditions are set aside: the entry answers to its own keys alone.`)
  }
  if (losses.regexKeys > 0) {
    lines.push(`${plural(losses.regexKeys, 'regular-expression key')} cannot be an alias and ${losses.regexKeys === 1 ? 'is' : 'are'} left behind.`)
  }
  if (losses.droppedKeys > 0) {
    lines.push(`${plural(losses.droppedKeys, 'key')} past the fifty-alias limit (or longer than 200 characters) ${losses.droppedKeys === 1 ? 'is' : 'are'} left behind.`)
  }
  if (losses.renamed > 0) {
    lines.push(`${plural(losses.renamed, 'entry', 'entries')} shared a name with another in the book and ${losses.renamed === 1 ? 'was' : 'were'} given a number, as "Name (2)".`)
  }
  return lines
}

const SKIP_WORDS: Record<LorebookSkip['reason'], string> = {
  'no-name': 'had neither a title nor a key to be called by',
  'no-content': 'had no text',
  'name-taken': 'is already in this atlas',
}

function SkipList({ skipped }: { skipped: readonly LorebookSkip[] }) {
  if (skipped.length === 0) return null
  return (
    <div className="mt-3">
      <p className="text-sm qt-text-secondary">Left out ({skipped.length}):</p>
      <ul className="mt-1 max-h-40 overflow-y-auto text-sm qt-text-secondary list-disc pl-5">
        {skipped.map((skip) => (
          <li key={`${skip.sourceId}-${skip.reason}`}>
            {skip.label} — {SKIP_WORDS[skip.reason]}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The always-on entries, which keep that in the Atlas. */
function AlwaysOnNote({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <p className="mt-3 text-sm qt-text-secondary">
      {plural(count, 'entry was', 'entries were')} always-on (&ldquo;constant&rdquo;) in SillyTavern, and {count === 1 ? 'stays' : 'stay'} always on
      here: told to every character who can reach {count === 1 ? 'it' : 'them'}, on every turn, named or not.
    </p>
  )
}

function LossList({ losses }: { losses: LorebookImportLosses }) {
  const lines = lossLines(losses)
  if (lines.length === 0) return null
  return (
    <div className="mt-3">
      <p className="text-sm qt-text-secondary">What does not come along from SillyTavern:</p>
      <ul className="mt-1 text-sm qt-text-secondary list-disc pl-5">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  )
}

export function AtlasLorebookImportDialog({
  container,
  containerLabel,
  source,
  existingNames,
  baseFolder,
  onClose,
}: AtlasLorebookImportDialogProps) {
  const mutations = useAtlasMutations()
  const fileInput = useRef<HTMLInputElement>(null)
  const [chosen, setChosen] = useState<ChosenFile | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [folder, setFolder] = useState(() =>
    source.kind === 'card' ? joinUnder(baseFolder, lorebookFolderName(source.summary.name)) : '',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<LorebookImportResult | null>(null)

  const plan = useMemo(
    () => (chosen ? planLorebookImport(chosen.book, { existingNames }) : null),
    [chosen, existingNames],
  )

  async function handleFile(file: File) {
    setReadError(null)
    setChosen(null)
    setError(null)
    try {
      const raw: unknown = JSON.parse(await file.text())
      const book = parseLorebook(raw)
      setChosen({ fileName: file.name, raw, book })
      setFolder(joinUnder(baseFolder, lorebookFolderName(book.name ?? file.name)))
    } catch (err) {
      setReadError(
        err instanceof LorebookFormatError
          ? err.message
          : err instanceof SyntaxError
            ? 'That file is not JSON. A SillyTavern lorebook is a .json file.'
            : 'That file could not be read.',
      )
    }
  }

  async function handleImport() {
    setBusy(true)
    setError(null)
    try {
      const outcome = source.kind === 'card'
        ? await mutations.importCardLorebook(source.characterId, { folder })
        : await mutations.importLorebook(container, {
            lorebook: chosen?.raw,
            name: chosen?.fileName.replace(/\.json$/i, '') ?? null,
            folder,
          })
      setResult(outcome)
      showSuccessToast(`${plural(outcome.created, 'entry', 'entries')} charted in the atlas`)
    } catch (err) {
      setError(describeAtlasRefusal(err, 'The lorebook would not be filed'))
    } finally {
      setBusy(false)
    }
  }

  const bookName = source.kind === 'card' ? source.summary.name : chosen?.book.name ?? chosen?.fileName ?? null
  const canImport = !busy && !result && (source.kind === 'card' ? source.summary.toFile > 0 : !!plan && plan.items.length > 0)

  const footer = result ? (
    <div className="flex justify-end">
      <button type="button" className="qt-button-primary" onClick={onClose}>
        Done
      </button>
    </div>
  ) : (
    <div className="flex justify-end gap-2">
      <button type="button" className="qt-button-secondary" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button type="button" className="qt-button-primary" onClick={() => void handleImport()} disabled={!canImport}>
        {busy ? 'Filing…' : 'Import'}
      </button>
    </div>
  )

  return (
    <BaseModal
      isOpen
      onClose={onClose}
      title={source.kind === 'card' ? "Bring in the card's lorebook" : 'Import a SillyTavern lorebook'}
      subtitle={`Into ${containerLabel}`}
      maxWidth="xl"
      busy={busy}
      dirty={false}
      footer={footer}
    >
      {result ? (
        <div>
          <p className="text-sm">
            {plural(result.created, 'entry', 'entries')} filed
            {result.folder ? ` in the folder "${result.folder}"` : ' at the front of the atlas'}
            {result.archived > 0 ? `, ${result.archived} of them folded away (archived) because they were turned off in SillyTavern` : ''}.
          </p>
          <AlwaysOnNote count={result.alwaysOn} />
          <LossList losses={result.losses} />
          <SkipList skipped={result.skipped} />
        </div>
      ) : (
        <div>
          {source.kind === 'file' ? (
            <>
              <p className="text-sm qt-text-secondary">
                Choose a World Info file from SillyTavern (or a character card saved as JSON that carries a lorebook). Each entry
                becomes an atlas entry: its title is the name, its keys are the aliases, and its text is what is known of it.
              </p>
              <div className="mt-3 flex items-center gap-2">
                <button type="button" className="qt-button-secondary qt-button-sm" onClick={() => fileInput.current?.click()} disabled={busy}>
                  Choose file…
                </button>
                <span className="text-sm qt-text-secondary truncate">{chosen?.fileName ?? 'No file chosen'}</span>
                <input
                  ref={fileInput}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  aria-label="Lorebook file"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (file) void handleFile(file)
                    e.target.value = ''
                  }}
                />
              </div>
              {readError && <p className="mt-2 text-sm qt-text-destructive">{readError}</p>}
            </>
          ) : (
            <p className="text-sm qt-text-secondary">
              The card this character arrived on carries a lorebook{bookName ? `, "${bookName}"` : ''}, of{' '}
              {plural(source.summary.entryCount, 'entry', 'entries')}. {source.summary.toFile === 0
                ? 'Every one of them is already in this atlas.'
                : `${plural(source.summary.toFile, 'entry is', 'entries are')} not yet in this character's atlas. Each becomes an atlas entry: its title is the name, its keys are the aliases, and its text is what is known of it.`}
            </p>
          )}

          {plan && chosen && (
            <div className="mt-4">
              <p className="text-sm">
                {bookName ? `"${bookName}": ` : ''}
                {plural(chosen.book.entries.length, 'entry', 'entries')} in the book; {plural(plan.items.length, 'entry', 'entries')} to file
                {plan.items.some((i) => i.archived) ? `, ${plan.items.filter((i) => i.archived).length} of them archived because they were turned off` : ''}.
              </p>
              <AlwaysOnNote count={plan.items.filter((i) => i.alwaysOn).length} />
              <LossList losses={plan.losses} />
              <SkipList skipped={plan.skipped} />
            </div>
          )}

          {(source.kind === 'card' || chosen) && (
            <label className="mt-4 block">
              <span className="text-sm qt-text-secondary">File them in the folder (leave empty for the front of the atlas)</span>
              <input
                type="text"
                className="qt-input mt-1 w-full"
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                disabled={busy}
                aria-label="Folder"
              />
            </label>
          )}
          {error && <p className="mt-2 text-sm qt-text-destructive">{error}</p>}
        </div>
      )}
    </BaseModal>
  )
}

/** A book's folder under the folder being browsed. */
function joinUnder(base: string, name: string): string {
  if (!name) return base
  return base ? `${base}/${name}` : name
}
