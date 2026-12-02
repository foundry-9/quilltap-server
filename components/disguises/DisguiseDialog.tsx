'use client'

/**
 * DisguiseDialog — "A Change of Face", the Salon's door to a seat's disguise.
 *
 * Opened from the mask button on a participant card (`ChatActions.onDisguise`,
 * built in SalonView). It shows what the seat wears now and the seat's
 * earlier wearings in this chat, the disguises its character can reach
 * (grouped by shelf, with search and a preview), how the room shall hear of
 * the change, who is in on it, and the buttons that put a disguise on, change
 * it, take it off, refresh it from its file or let more seats in. Every
 * change is one `POST ?action=disguise` (`lib/disguises/wear.ts`), which
 * waits for a running turn chain — the dialog is busy meanwhile — and is
 * refused while an autonomous run is running.
 *
 * Names and faces in the dialog come from the chat's ledger
 * (`useDisguiseLedger`); the seat itself is the real character.
 *
 * Design of record: docs/developer/features/disguises.md ("The Salon").
 *
 * @module components/disguises/DisguiseDialog
 */

import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import BaseModal from '@/components/ui/BaseModal'
import { Icon } from '@/components/ui/icon'
import { Spinner } from '@/components/ui/Spinner'
import { SegmentedRadioGroup, segmentedButtonClass, type SegmentedOption } from '@/components/ui/SegmentedRadioGroup'
import { useItemDialogOptional } from '@/components/providers/item-dialog-provider'
import { apiErrorMessage, apiFetch, ApiFetchError } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useCharactersList } from '@/lib/hooks/use-characters-list'
import { useDisguiseLedger } from '@/lib/hooks/use-disguise-ledger'
import { useDisguiseHeldMail } from '@/lib/hooks/use-disguises'
import {
  groupDisguisesByShelf,
  useReachableDisguises,
  type ReachableDisguise,
} from '@/lib/hooks/use-reachable-disguises'
import { containerOfDisguiseOrigin, disguiseOriginLabel, GENERAL_DISGUISE_CONTAINER } from '@/lib/disguises/container'
import { showErrorToast, showInfoToast, showSuccessToast, showWarningToast } from '@/lib/toast'
import { formatDate } from '@/lib/format-time'
import { DisguisePortrait, DisguisePreview, disguisePortraitUrl } from './disguise-preview'

/** How the room hears of a change. */
export type DisguiseAnnounce = 'swap' | 'reveal' | 'none'

const ANNOUNCE_OPTIONS: readonly SegmentedOption<DisguiseAnnounce>[] = [
  { value: 'swap', label: 'Slip out, stroll in', title: 'To the room, one person leaves and a stranger arrives' },
  { value: 'reveal', label: 'Before their very eyes', title: 'Everyone present watches it happen and knows who it is' },
  { value: 'none', label: 'Not a word', title: 'Nothing is said; the name simply changes' },
]

/** A seat as the dialog names it. */
export interface DisguiseDialogSeat {
  participantId: string
  /** The real character. */
  characterId: string
  /** The real character's name. */
  name: string
}

export interface DisguiseDialogProps {
  isOpen: boolean
  onClose: () => void
  chatId: string
  /** The chat's project, whose shelf the seat can reach. */
  projectId?: string | null
  /** The seat whose face changes. */
  seat: DisguiseDialogSeat
  /** The other seats present (for "Who is in on it?" and the name check). */
  otherSeats: DisguiseDialogSeat[]
  /** Set while nothing may change (an autonomous run is running): the reason. */
  blockedReason?: string | null
}

type DisguiseOp = 'put-on' | 'take-off' | 'change' | 'refresh' | 'set-audience'

interface DisguiseRequestBody {
  participantId: string
  op: DisguiseOp
  disguise?: { mountPointId: string; path: string }
  announce?: DisguiseAnnounce
  knownTo?: 'everyone' | string[]
  dress?: boolean
  changeBack?: boolean
}

interface DisguiseActionResult {
  data: {
    hostMessageId: string | null
    impostorOf: string[]
    outfitSkipped: string[]
    mailReleased: number | boolean
  }
}

/** Lower-cased, trimmed: how two names are compared. Pure. */
function fold(name: string): string {
  return name.trim().toLocaleLowerCase()
}

/** Every name a disguise answers to, folded. Pure. */
function disguiseNames(disguise: Pick<ReachableDisguise, 'name' | 'aliases'>): Set<string> {
  return new Set([disguise.name, ...disguise.aliases].map(fold).filter(Boolean))
}

/** How a refusal reads to the operator. */
function refusalMessage(err: unknown): string {
  if (err instanceof ApiFetchError && err.info && typeof err.info === 'object') {
    const info = err.info as { code?: string; details?: { name?: unknown } }
    if (info.code === 'NAME_IN_ROOM') {
      const name = typeof info.details?.name === 'string' ? info.details.name : 'That name'
      return `${name} already answers to someone in the room. The Host cannot have two of them about.`
    }
    if (info.code === 'RUN_IN_PROGRESS') {
      return 'The autonomous room is running. Pause it before anyone changes their face.'
    }
  }
  return apiErrorMessage(err, 'The change of face could not be made.')
}

/** A workspace character, as the impostor check reads it. */
interface NamedCharacter {
  id: string
  name: string
  aliases?: string[] | null
}

export function DisguiseDialog({
  isOpen,
  onClose,
  chatId,
  projectId = null,
  seat,
  otherSeats,
  blockedReason = null,
}: Readonly<DisguiseDialogProps>) {
  const queryClient = useQueryClient()
  const overlay = useDisguiseLedger(chatId)
  const reach = useReachableDisguises(seat.characterId, { projectId, chatId, enabled: isOpen })
  const charactersQuery = useCharactersList<NamedCharacter>(undefined, { enabled: isOpen })
  const libraryDialog = useItemDialogOptional('disguises')

  const current = overlay.disguiseAt(seat.participantId)
  const shownName = current?.name ?? seat.name
  const earlier = useMemo(
    () => overlay.ledger.wearingsOf(seat.participantId).filter((w) => w.to !== null).reverse(),
    [overlay.ledger, seat.participantId],
  )
  const currentAudience = current ? overlay.ledger.audience(current.wearing) : null

  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [announce, setAnnounce] = useState<DisguiseAnnounce>('swap')
  const [inOnIt, setInOnIt] = useState<Set<string>>(() => new Set())
  const [dress, setDress] = useState(true)
  const [changeBack, setChangeBack] = useState(true)
  const [refusal, setRefusal] = useState<string | null>(null)

  const shelves = useMemo(() => {
    const term = fold(search)
    const all = reach.data ?? []
    const matching = term
      ? all.filter((d) => [d.name, ...d.aliases].some((n) => fold(n).includes(term)))
      : all
    return groupDisguisesByShelf(matching)
  }, [reach.data, search])

  const selected = useMemo(
    () => (reach.data ?? []).find((d) => `${d.mountPointId}:${d.path}` === selectedId) ?? null,
    [reach.data, selectedId],
  )
  const selectedIsWorn = Boolean(selected && current && selected.id === current.wearing.disguiseId)

  const heldMail = useDisguiseHeldMail(
    selected ? containerOfDisguiseOrigin(selected.origin, GENERAL_DISGUISE_CONTAINER) : null,
    selected?.id ?? null,
  )

  // The name check, before anything is sent: a seat present who answers to
  // the name (refused by the server), else a character elsewhere (an impostor).
  const nameCheck = ((): { inRoom: string | null; impostorOf: string[] } => {
    if (!selected) return { inRoom: null, impostorOf: [] }
    const names = disguiseNames(selected)
    const seatedIds = new Set([seat.characterId, ...otherSeats.map((s) => s.characterId)])
    for (const other of otherSeats) {
      const otherNames = [other.name, overlay.nameAt(other.participantId)].filter((n): n is string => !!n)
      const clash = otherNames.find((n) => names.has(fold(n)))
      if (clash) return { inRoom: clash, impostorOf: [] }
    }
    const impostorOf = (charactersQuery.data ?? [])
      .filter((c) => !seatedIds.has(c.id))
      .filter((c) => [c.name, ...(c.aliases ?? [])].some((n) => names.has(fold(n))))
      .map((c) => c.name)
    return { inRoom: null, impostorOf }
  })()

  const mutation = useMutation({
    mutationFn: (body: DisguiseRequestBody) =>
      apiFetch<DisguiseActionResult>(`/api/v1/chats/${chatId}?action=disguise`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    onSuccess: (result, body) => {
      const { impostorOf = [], outfitSkipped = [], mailReleased } = result?.data ?? {}
      const done: Record<DisguiseOp, string> = {
        'put-on': 'The disguise is on.',
        change: 'A new face, and nobody the wiser.',
        'take-off': 'The disguise is off.',
        refresh: 'The disguise has been refreshed from its file.',
        'set-audience': 'They are in on it now.',
      }
      showSuccessToast(done[body.op])
      if (impostorOf.length > 0) {
        showWarningToast(`An impostor walks among us: the room will take them for ${impostorOf.join(', ')}.`)
      }
      if (outfitSkipped.length > 0) {
        showInfoToast(`Not to be found in the wardrobe: ${outfitSkipped.join(', ')}.`)
      }
      const released = typeof mailReleased === 'number' ? mailReleased : mailReleased ? 1 : 0
      if (released > 0) {
        showInfoToast(released === 1 ? 'A letter that was waiting has been delivered.' : `${released} letters that were waiting have been delivered.`)
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats.disguiseLedger(chatId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats.avatarTimeline(chatId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats.detail(chatId) })
      setRefusal(null)
      onClose()
    },
    onError: (err) => {
      const message = refusalMessage(err)
      setRefusal(message)
      showErrorToast(message)
    },
  })
  const busy = mutation.isPending
  const disabled = busy || Boolean(blockedReason)

  const toggleInOnIt = (participantId: string, on: boolean) => {
    setInOnIt((prev) => {
      const next = new Set(prev)
      if (on) next.add(participantId)
      else next.delete(participantId)
      return next
    })
  }

  const alreadyIn = (participantId: string): boolean =>
    currentAudience ? currentAudience.everyone || currentAudience.seats.has(participantId) : false

  const knownToForSend = (): string[] | undefined => {
    if (announce === 'reveal') return undefined
    const seats = otherSeats.map((s) => s.participantId).filter((id) => inOnIt.has(id))
    return seats.length > 0 ? seats : undefined
  }

  const send = (op: DisguiseOp) => {
    setRefusal(null)
    const body: DisguiseRequestBody = { participantId: seat.participantId, op }
    if (op === 'put-on' || op === 'change') {
      if (!selected) return
      body.disguise = { mountPointId: selected.mountPointId, path: selected.path }
      body.announce = announce
      const knownTo = knownToForSend()
      if (knownTo) body.knownTo = knownTo
      if (selected.outfit.length > 0) body.dress = dress
    } else if (op === 'take-off') {
      body.announce = announce
      if (current?.wearing.outfitEntryBefore != null) body.changeBack = changeBack
    } else if (op === 'set-audience') {
      const newcomers = otherSeats.map((s) => s.participantId).filter((id) => inOnIt.has(id) && !alreadyIn(id))
      if (newcomers.length === 0) return
      body.knownTo = newcomers
    }
    mutation.mutate(body)
  }

  const newcomersTicked = otherSeats.some((s) => inOnIt.has(s.participantId) && !alreadyIn(s.participantId))
  const canPutOn = !current && Boolean(selected) && !nameCheck.inRoom
  const canChange = Boolean(current && selected && !selectedIsWorn) && !nameCheck.inRoom

  const footer = (
    <div className="qt-disguise-dialog-actions">
      {libraryDialog && (
        <button
          type="button"
          className="qt-button qt-button-ghost mr-auto"
          onClick={() => libraryDialog.open({ characterId: seat.characterId, chatId })}
          disabled={busy}
        >
          Manage Disguises…
        </button>
      )}
      {current && (
        <>
          <button type="button" className="qt-button qt-button-secondary" onClick={() => send('refresh')} disabled={disabled}>
            Refresh from the File
          </button>
          {announce !== 'reveal' && (
            <button
              type="button"
              className="qt-button qt-button-secondary"
              onClick={() => send('set-audience')}
              disabled={disabled || !newcomersTicked}
              title={newcomersTicked ? undefined : 'Tick someone who is not yet in on it'}
            >
              Let Them In
            </button>
          )}
          <button type="button" className="qt-button qt-button-secondary" onClick={() => send('take-off')} disabled={disabled}>
            Take It Off
          </button>
          <button type="button" className="qt-button qt-button-primary" onClick={() => send('change')} disabled={disabled || !canChange}>
            Change
          </button>
        </>
      )}
      {!current && (
        <button type="button" className="qt-button qt-button-primary" onClick={() => send('put-on')} disabled={disabled || !canPutOn}>
          Put It On
        </button>
      )}
    </div>
  )

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="A Change of Face"
      subtitle={current ? `${seat.name}, presently going about as ${current.name}` : `${seat.name}, as themself`}
      maxWidth="3xl"
      busy={busy}
      showCloseButton
      footer={footer}
      data-testid="disguise-dialog"
    >
      {blockedReason && (
        <div className="qt-alert qt-alert-warning text-sm mb-3" role="status">
          {blockedReason}
        </div>
      )}
      {busy && (
        <div className="flex items-center gap-2 text-sm qt-text-secondary mb-3" role="status">
          <Spinner className="w-4 h-4" /> Waiting for the room to finish speaking…
        </div>
      )}
      {refusal && (
        <div className="qt-alert qt-alert-error text-sm mb-3" role="alert">
          {refusal}
        </div>
      )}

      <section className="qt-disguise-dialog-section" aria-labelledby="disguise-now-heading">
        <h3 id="disguise-now-heading" className="qt-label">Wearing now</h3>
        <div className="qt-disguise-dialog-now">
          {current ? (
            <>
              <DisguisePortrait url={current.portraitUrl} size={48} name={current.name} />
              <div className="min-w-0">
                <div className="font-semibold qt-text-primary">{current.name}</div>
                <div className="qt-disguise-wearer-line">
                  <Icon name="mask" className="w-3 h-3" /> {seat.name}, in disguise since {formatDate(current.wearing.from)}
                </div>
                {currentAudience && (
                  <div className="qt-disguise-preview-facts">
                    {currentAudience.everyone
                      ? 'Everyone is in on it.'
                      : currentAudience.seats.size === 0
                        ? 'Nobody else is in on it.'
                        : `In on it: ${otherSeats.filter((s) => currentAudience.seats.has(s.participantId)).map((s) => overlay.shownName(s.participantId, s.name)).join(', ')}`}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="text-sm qt-text-secondary">Their own face — no disguise at present.</div>
          )}
        </div>
        {earlier.length > 0 && (
          <div className="qt-disguise-dialog-history" aria-label="Earlier disguises in this chat">
            <span className="font-medium">Earlier in this chat:</span>
            {earlier.map((w) => (
              <span key={`${w.disguiseId}:${w.from}`}>
                {w.snapshot.name} — {formatDate(w.from)} to {w.to ? formatDate(w.to) : 'now'}
              </span>
            ))}
          </div>
        )}
      </section>

      <div className="qt-disguise-dialog-columns">
        <section className="qt-disguise-dialog-section" aria-labelledby="disguise-shelves-heading">
          <h3 id="disguise-shelves-heading" className="qt-label">The disguises within reach</h3>
          <input
            type="search"
            className="qt-input w-full"
            placeholder="Search by name or alias"
            aria-label="Search disguises"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="qt-disguise-dialog-shelves">
            {reach.isLoading ? (
              <div className="flex items-center gap-2 text-sm qt-text-secondary">
                <Spinner className="w-4 h-4" /> Rummaging through the dressing room…
              </div>
            ) : shelves.length === 0 ? (
              <div className="text-sm qt-text-secondary">
                {search ? 'No disguise answers to that.' : 'Not a single disguise within reach. Make one in the library.'}
              </div>
            ) : (
              shelves.map((shelf) => (
                <div key={shelf.key} role="group" aria-label={disguiseOriginLabel(shelf.origin) ?? shelf.origin.name}>
                  <div className="qt-disguise-dialog-shelf-heading">{disguiseOriginLabel(shelf.origin) ?? shelf.origin.name}</div>
                  {shelf.disguises.map((d) => {
                    const key = `${d.mountPointId}:${d.path}`
                    const worn = current?.wearing.disguiseId === d.id
                    return (
                      <button
                        key={key}
                        type="button"
                        className="qt-disguise-choice"
                        aria-pressed={selectedId === key}
                        onClick={() => setSelectedId(key)}
                        disabled={busy}
                      >
                        <DisguisePortrait url={disguisePortraitUrl(d.imageFileId)} size={28} name={d.name} />
                        <span className="min-w-0 flex-1 truncate">{d.name}</span>
                        {worn && <span className="qt-badge-secondary text-xs">Worn now</span>}
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>
        </section>

        <section className="qt-disguise-dialog-section" aria-label="The chosen disguise">
          {selected ? (
            <DisguisePreview
              disguise={selected}
              heldLetters={heldMail.loading ? null : heldMail.letters.length}
              impostorOf={nameCheck.impostorOf}
              nameInRoom={nameCheck.inRoom}
            />
          ) : (
            <div className="text-sm qt-text-secondary">Choose a disguise to see who the room would meet.</div>
          )}
        </section>
      </div>

      <section className="qt-disguise-dialog-section" aria-labelledby="disguise-announce-heading">
        <h3 id="disguise-announce-heading" className="qt-label">How shall the room hear of it?</h3>
        <SegmentedRadioGroup
          options={ANNOUNCE_OPTIONS}
          value={announce}
          onSelect={setAnnounce}
          ariaLabel="How shall the room hear of it?"
          disabled={disabled}
          className="flex flex-wrap"
          optionClassName={segmentedButtonClass('sm')}
        />
      </section>

      {announce !== 'reveal' && otherSeats.length > 0 && (
        <section className="qt-disguise-dialog-section" aria-labelledby="disguise-audience-heading">
          <h3 id="disguise-audience-heading" className="qt-label">Who is in on it?</h3>
          <div className="qt-disguise-dialog-audience">
            {otherSeats.map((other) => {
              const already = alreadyIn(other.participantId)
              const id = `disguise-in-on-it-${other.participantId}`
              return (
                <label key={other.participantId} htmlFor={id} className="flex items-center gap-2 text-sm">
                  <input
                    id={id}
                    type="checkbox"
                    className="qt-checkbox"
                    checked={already || inOnIt.has(other.participantId)}
                    disabled={disabled || already}
                    onChange={(e) => toggleInOnIt(other.participantId, e.target.checked)}
                  />
                  <span>{overlay.shownName(other.participantId, other.name)}</span>
                  {already && <span className="qt-text-xs">already knows</span>}
                </label>
              )
            })}
          </div>
        </section>
      )}

      {selected && selected.outfit.length > 0 && (!current || !selectedIsWorn) && (
        <label className="flex items-center gap-2 text-sm mb-2">
          <input
            type="checkbox"
            className="qt-checkbox"
            checked={dress}
            disabled={disabled}
            onChange={(e) => setDress(e.target.checked)}
          />
          Dress the part
        </label>
      )}
      {current && current.wearing.outfitEntryBefore != null && (
        <label className="flex items-center gap-2 text-sm mb-2">
          <input
            type="checkbox"
            className="qt-checkbox"
            checked={changeBack}
            disabled={disabled}
            onChange={(e) => setChangeBack(e.target.checked)}
          />
          Change back (when taking it off)
        </label>
      )}
      {shownName !== seat.name && <span className="sr-only">{seat.name} is disguised as {shownName}.</span>}
    </BaseModal>
  )
}

export default DisguiseDialog
