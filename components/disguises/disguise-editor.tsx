'use client'

/**
 * The disguise editor — make or alter one disguise.
 *
 * A disguise replaces every outward fact of whoever wears it (D8): a field
 * left empty here is empty for the room — no pronouns stated, no age, no
 * description given to a model or a painter. So the form is the whole of
 * what others will know: the name and aliases; pronouns (the character
 * picker, shared); a fixed age; the three vantage-point texts with the same
 * hint copy a character's carry (`components/prompt-fields/field-hints.ts`;
 * third person, read only by others); the five image prompts, all optional;
 * whether there is a body to draw as one; the outfit that goes on with it;
 * the notes for the wearer (second person, read by the wearer alone); the
 * folder. An existing disguise also has its portraits, the letters waiting
 * for it, and an *Archived* switch.
 *
 * A refusal for a name already on the shelf (`NAME_TAKEN`) is shown under the
 * name, where the remedy is.
 *
 * @module components/disguises/disguise-editor
 */

import { useId, useState, type ReactNode } from 'react'
import { BaseModal } from '@/components/ui/BaseModal'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { queryKeys } from '@/lib/query/keys'
import { PHYSICAL_PROMPT_LIMITS } from '@/lib/characters/physical-description-limits'
import {
  DISGUISE_MAX_ALIASES,
  DISGUISE_NAME_MAX,
  normalizeDisguiseAliases,
  type DisguisePhysicalPrompts,
  type DisguiseWithOrigin,
} from '@/lib/schemas/disguise.types'
import { disguiseImagesUrl, type DisguiseContainer } from '@/lib/disguises/container'
import {
  DisguiseRequestError,
  disguiseRequest,
  useDisguiseFolders,
  useDisguiseImages,
  type DisguiseBody,
  type DisguisePatch,
} from '@/lib/hooks/use-disguises'
import { PROMPT_FIELD_HINTS, type PromptFieldHint } from '@/components/prompt-fields/field-hints'
import { PromptFieldLabel } from '@/components/prompt-fields/PromptFieldLabel'
import { PronounsField } from '@/components/characters/fields/PronounsField'
import type { Pronouns } from '@/components/characters/fields/types'
import { AtlasAliasInput } from '@/components/atlas/atlas-alias-input'
import { ItemFolderField } from '@/components/item-browser/ItemFolderField'
import { ItemPicturesSection, type ItemPicturesSpec } from '@/components/item-browser/ItemPicturesSection'
import type { DisguiseActions } from './hooks/useDisguiseActions'
import { describeDisguiseRefusal } from './hooks/useDisguiseActions'
import { DisguiseOutfitField } from './disguise-outfit-field'
import { DisguiseHeldMail } from './disguise-held-mail'

interface DisguiseEditorProps {
  /** The shelf a new disguise is made on; an edited one's own shelf. */
  container: DisguiseContainer
  containerLabel: string
  /** null to create. */
  disguise: DisguiseWithOrigin | null
  initialFolder?: string
  actions: Pick<DisguiseActions, 'mutations'>
  onClose: () => void
  onSaved: () => void
}

/** The five image prompts, by their file keys, with their limits and labels. */
const PROMPT_VARIANTS = [
  { key: 'headAndShoulders', label: 'Head and shoulders', limit: PHYSICAL_PROMPT_LIMITS.headAndShouldersPrompt },
  { key: 'short', label: 'Short', limit: PHYSICAL_PROMPT_LIMITS.shortPrompt },
  { key: 'medium', label: 'Medium', limit: PHYSICAL_PROMPT_LIMITS.mediumPrompt },
  { key: 'long', label: 'Long', limit: PHYSICAL_PROMPT_LIMITS.longPrompt },
  { key: 'complete', label: 'Complete', limit: PHYSICAL_PROMPT_LIMITS.completePrompt },
] as const satisfies ReadonlyArray<{ key: keyof DisguisePhysicalPrompts; label: string; limit: number }>

type PromptKey = (typeof PROMPT_VARIANTS)[number]['key']

/** The notes for the wearer: the one field addressed to the wearer, read by nobody else. */
const WEARER_NOTES_HINT: PromptFieldHint = {
  label: 'Notes for the wearer',
  helper:
    'How to carry the part — the accent, the limp, what never to mention. Addressed to whoever wears the disguise, and read by them alone.',
  example: 'You speak slowly, as if every word cost you a sovereign. You never take off your gloves.',
}

interface Draft {
  name: string
  aliases: string[]
  pronouns: Pronouns | null
  age: string
  identity: string
  description: string
  physicalDescription: string
  prompts: Record<PromptKey, string>
  humanoid: boolean
  outfit: string[]
  wearerNotes: string
  folder: string
  archived: boolean
}

function draftOf(disguise: DisguiseWithOrigin | null, folder: string): Draft {
  const prompts = disguise?.physicalPrompts ?? {}
  return {
    name: disguise?.name ?? '',
    aliases: disguise?.aliases ?? [],
    pronouns: disguise?.pronouns ?? null,
    age: disguise?.age === null || disguise?.age === undefined ? '' : String(disguise.age),
    identity: disguise?.identity ?? '',
    description: disguise?.description ?? '',
    physicalDescription: disguise?.physicalDescription ?? '',
    prompts: {
      headAndShoulders: prompts.headAndShoulders ?? '',
      short: prompts.short ?? '',
      medium: prompts.medium ?? '',
      long: prompts.long ?? '',
      complete: prompts.complete ?? '',
    },
    humanoid: disguise?.humanoid ?? true,
    outfit: disguise?.outfit ?? [],
    wearerNotes: disguise?.wearerNotes ?? '',
    folder: disguise?.folder ?? folder,
    archived: !!disguise?.archivedAt,
  }
}

const orNull = (value: string): string | null => (value.trim() ? value : null)

/** A whole, non-negative age, `null` for empty, or `undefined` when the text is no age at all. */
export function parseDisguiseAge(text: string): number | null | undefined {
  const trimmed = text.trim()
  if (!trimmed) return null
  if (!/^\d+$/.test(trimmed)) return undefined
  const age = Number(trimmed)
  return age <= 100000 ? age : undefined
}

/** Pronouns ready to send: `null` for none, `undefined` when a custom set is missing a part. */
export function cleanDisguisePronouns(pronouns: Pronouns | null): Pronouns | null | undefined {
  if (!pronouns) return null
  const clean = {
    subject: pronouns.subject.trim(),
    object: pronouns.object.trim(),
    possessive: pronouns.possessive.trim(),
  }
  if (!clean.subject && !clean.object && !clean.possessive) return null
  if (!clean.subject || !clean.object || !clean.possessive) return undefined
  return clean
}

/** A labelled textarea under a prompt-field header. */
function TextField({
  id,
  hint,
  value,
  rows = 3,
  disabled,
  onChange,
  footer,
}: {
  id: string
  hint: PromptFieldHint
  value: string
  rows?: number
  disabled: boolean
  onChange: (value: string) => void
  footer?: ReactNode
}) {
  return (
    <div>
      <PromptFieldLabel hint={hint} htmlFor={id} optional />
      <textarea
        id={id}
        rows={rows}
        className="qt-textarea w-full"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
      {footer}
    </div>
  )
}

export function DisguiseEditor({
  container,
  containerLabel,
  disguise,
  initialFolder = '',
  actions,
  onClose,
  onSaved,
}: DisguiseEditorProps) {
  const fieldId = useId()
  const [draft, setDraft] = useState<Draft>(() => draftOf(disguise, initialFolder))
  const [saving, setSaving] = useState(false)
  const [nameRefusal, setNameRefusal] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const { folders } = useDisguiseFolders(container)

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }))
    if (key === 'name') setNameRefusal(null)
    setFormError(null)
  }
  const setPrompt = (key: PromptKey, value: string) => set('prompts', { ...draft.prompts, [key]: value })

  const save = async () => {
    const name = draft.name.trim()
    if (!name) {
      setNameRefusal('Every disguise needs a name to answer to.')
      return
    }
    const age = parseDisguiseAge(draft.age)
    if (age === undefined) {
      setFormError('An age is a whole number of years, or nothing at all.')
      return
    }
    const pronouns = cleanDisguisePronouns(draft.pronouns)
    if (pronouns === undefined) {
      setFormError('Custom pronouns need all three parts, or none.')
      return
    }
    const fields = {
      name,
      // An alias that has since become the name is dropped (the server would too).
      aliases: normalizeDisguiseAliases(name, draft.aliases),
      pronouns,
      age,
      identity: orNull(draft.identity),
      description: orNull(draft.description),
      physicalDescription: orNull(draft.physicalDescription),
      physicalPrompts: Object.fromEntries(
        PROMPT_VARIANTS.flatMap(({ key }) => (draft.prompts[key].trim() ? [[key, draft.prompts[key]]] : [])),
      ) as DisguisePhysicalPrompts,
      humanoid: draft.humanoid,
      outfit: draft.outfit,
      wearerNotes: orNull(draft.wearerNotes),
      folder: draft.folder,
    }
    setSaving(true)
    try {
      if (!disguise) {
        const body: DisguiseBody = { ...fields, metadata: {} }
        await actions.mutations.create(container, body)
        showSuccessToast(`"${name}" is stitched and hung`)
      } else {
        const body: DisguisePatch = {
          ...fields,
          ...(draft.archived !== !!disguise.archivedAt ? { archived: draft.archived } : {}),
        }
        await actions.mutations.update(container, disguise.id, body)
        showSuccessToast('Saved')
      }
      onSaved()
    } catch (error) {
      if (error instanceof DisguiseRequestError && error.code === 'NAME_TAKEN') {
        setNameRefusal(describeDisguiseRefusal(error, 'That name is taken'))
      } else {
        showErrorToast(describeDisguiseRefusal(error, 'The disguise would not be saved'))
      }
    } finally {
      setSaving(false)
    }
  }

  const nameErrorId = `${fieldId}-name-error`

  return (
    <BaseModal
      isOpen
      onClose={onClose}
      title={disguise ? `Edit ${disguise.name}` : 'New disguise'}
      maxWidth="2xl"
      closeOnClickOutside={!saving}
      footer={(
        <div className="flex items-center justify-end gap-2">
          {formError && (
            <p role="alert" className="qt-text-xs qt-text-destructive mr-auto">{formError}</p>
          )}
          <button type="button" className="qt-button-secondary qt-button-sm" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className="qt-button-primary qt-button-sm" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      )}
    >
      <div className="space-y-4">
        <p className="qt-text-xs qt-text-secondary">
          {disguise ? 'Hangs in' : 'Will hang in'} {containerLabel}. Whoever wears it shows the room only what is written
          here — a field left empty is empty for everyone, and nothing of the wearer shows through.
        </p>

        <div className="space-y-1">
          <label className="text-sm qt-text" htmlFor={`${fieldId}-name`}>Name</label>
          <input
            id={`${fieldId}-name`}
            type="text"
            className="qt-input qt-input-sm w-full"
            value={draft.name}
            maxLength={DISGUISE_NAME_MAX}
            placeholder="Count Orlov"
            disabled={saving}
            aria-invalid={nameRefusal ? true : undefined}
            aria-describedby={nameRefusal ? nameErrorId : undefined}
            onChange={(e) => set('name', e.target.value)}
          />
          {nameRefusal && (
            <p id={nameErrorId} role="alert" className="qt-text-xs qt-text-destructive">
              {nameRefusal}
            </p>
          )}
        </div>

        <AtlasAliasInput
          id={`${fieldId}-aliases`}
          label="Aliases"
          aliases={draft.aliases}
          name={draft.name}
          max={DISGUISE_MAX_ALIASES}
          hint={(
            <>
              Other names the disguise answers to — &ldquo;the Count&rdquo;, &ldquo;Orlov&rdquo;. Press Enter or a comma after
              each; Backspace in an empty field takes the last one off. Up to {DISGUISE_MAX_ALIASES}.
            </>
          )}
          placeholder="the Count, Orlov"
          onChange={(aliases) => set('aliases', aliases)}
          disabled={saving}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <PronounsField
            id={`${fieldId}-pronouns`}
            pronouns={{ value: draft.pronouns, onChange: (value) => set('pronouns', value) }}
            description="How the room refers to whoever wears it. Not set states none at all."
            disabled={saving}
          />
          <div>
            <label htmlFor={`${fieldId}-age`} className="block qt-text-label mb-1">Age</label>
            <p className="text-xs qt-text-secondary mb-2">A fixed number of years; it never grows older. Leave empty to state none.</p>
            <input
              id={`${fieldId}-age`}
              type="text"
              inputMode="numeric"
              className="qt-input"
              value={draft.age}
              disabled={saving}
              placeholder="54"
              onChange={(e) => set('age', e.target.value)}
            />
          </div>
        </div>

        <TextField
          id={`${fieldId}-identity`}
          hint={PROMPT_FIELD_HINTS.identity}
          value={draft.identity}
          disabled={saving}
          onChange={(value) => set('identity', value)}
        />
        <TextField
          id={`${fieldId}-description`}
          hint={PROMPT_FIELD_HINTS.description}
          value={draft.description}
          disabled={saving}
          onChange={(value) => set('description', value)}
        />
        <TextField
          id={`${fieldId}-physical`}
          hint={PROMPT_FIELD_HINTS.physicalDescription}
          value={draft.physicalDescription}
          rows={4}
          disabled={saving}
          onChange={(value) => set('physicalDescription', value)}
        />

        <details className="space-y-2">
          <summary className="text-sm qt-text cursor-pointer">Image prompts (optional)</summary>
          <p className="qt-text-xs qt-text-secondary">
            Shorter cuts of the physical description for the painters, each for its own frame. Leave any empty and the
            painters fall back to the next that is filled, and at last to the physical description itself.
          </p>
          {PROMPT_VARIANTS.map(({ key, label, limit }) => (
            <div key={key} className="space-y-1">
              <label className="text-sm qt-text" htmlFor={`${fieldId}-prompt-${key}`}>{label}</label>
              <textarea
                id={`${fieldId}-prompt-${key}`}
                rows={2}
                className="qt-textarea w-full"
                value={draft.prompts[key]}
                maxLength={limit}
                disabled={saving}
                onChange={(e) => setPrompt(key, e.target.value)}
              />
              <p className="qt-text-xs qt-text-secondary">{draft.prompts[key].length} / {limit} characters</p>
            </div>
          ))}
        </details>

        <label className="flex items-start gap-2 text-sm qt-text">
          <input
            type="checkbox"
            className="qt-checkbox mt-0.5"
            checked={draft.humanoid}
            disabled={saving}
            onChange={(e) => set('humanoid', e.target.checked)}
          />
          <span>
            Has a body that can be drawn as one
            <span className="block qt-text-xs qt-text-secondary">
              Clear it for a disguise with no figure to paint — a voice on the wireless, a cloud of steam — and every
              painter treats the wearer as a thing, not a person.
            </span>
          </span>
        </label>

        <DisguiseOutfitField
          container={container}
          value={draft.outfit}
          onChange={(outfit) => set('outfit', outfit)}
          disabled={saving}
        />

        <TextField
          id={`${fieldId}-wearer-notes`}
          hint={WEARER_NOTES_HINT}
          value={draft.wearerNotes}
          disabled={saving}
          onChange={(value) => set('wearerNotes', value)}
        />

        <ItemFolderField
          id={`${fieldId}-folder`}
          folders={folders}
          value={draft.folder}
          onChange={(folder) => set('folder', folder)}
          rootLabel="Disguises (top level)"
          placeholder="e.g., Nobility/Russian"
          hint="Where it hangs for your browsing; it never changes who may wear it."
          labelClassName="text-sm qt-text block mb-1"
          inputClassName="qt-input qt-input-sm w-full"
          selectClassName="qt-select qt-select-sm w-full"
        />

        {disguise && (
          <>
            <label className="flex items-start gap-2 text-sm qt-text">
              <input
                type="checkbox"
                className="qt-checkbox mt-0.5"
                checked={draft.archived}
                disabled={saving}
                onChange={(e) => set('archived', e.target.checked)}
              />
              <span>
                Archived
                <span className="block qt-text-xs qt-text-secondary">
                  Packed away: kept, but no longer offered to anyone.
                </span>
              </span>
            </label>
            <ItemPicturesSection spec={DISGUISE_PICTURES} container={container} itemId={disguise.id} itemTitle={disguise.name} />
            <DisguiseHeldMail container={container} disguiseId={disguise.id} disguiseName={disguise.name} />
          </>
        )}
      </div>
    </BaseModal>
  )
}

/** An existing disguise's portraits: the shared section, with the Disguises' wording. */
const DISGUISE_PICTURES: ItemPicturesSpec = {
  kind: 'disguises',
  useImages: useDisguiseImages,
  imagesUrl: disguiseImagesUrl,
  request: disguiseRequest,
  refreshKeys: (disguiseId) => [queryKeys.disguises.images(disguiseId), queryKeys.disguises.lists],
  describeError: describeDisguiseRefusal,
  generatingLabel: 'Sitting for the portrait…',
  emptyText: (
    <>
      No portrait yet. The current one is the face the disguise shows in the Salon until a fresh avatar is drawn.
      Generate paints one from the physical description.
    </>
  ),
  viewLabel: (index, name) => `View portrait ${index + 1} of ${name} full screen`,
  uploadLabel: (name) => `Upload a portrait of ${name}`,
  headingIdPrefix: 'disguise-pictures',
  noteCurrent: true,
}
