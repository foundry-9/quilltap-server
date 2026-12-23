import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { containerOfDisguiseOrigin, disguiseOriginLabel, GENERAL_DISGUISE_CONTAINER } from '@/lib/disguises/container';
import { formatDate } from '@/lib/format-time';
import { choiceKey } from '@/lib/ui/disguises/arrives-as';
import { checkDisguiseName, type NameCheckCharacter, type NameCheckSeat } from '@/lib/ui/disguises/name-check';
import { disguisePortraitUrl } from '@/lib/ui/disguises/preview';
import { groupDisguisesByShelf } from '@/lib/ui/disguises/reach';
import { ANNOUNCE_OPTIONS, type DisguiseAnnounce, type DisguiseOp, type DisguiseRequestBody } from '@/lib/ui/disguises/wear';
import { segmentedButtonClass } from '@/lib/ui/segmented';
import { foldName } from '@/lib/utils/fold-name';

import { injectCharactersList } from '../../data/characters-list';
import { Icon } from '../../ui/icon';
import { Modal, ModalFooter } from '../../ui/modal';
import { SegmentedRadioGroup } from '../../ui/segmented-radio-group';
import { Spinner } from '../../ui/spinner';
import { DisguisePortrait, DisguisePreview } from './disguise-preview';
import { injectDisguiseHeldMail } from './disguises-data';
import { DisguisesDialog } from './disguises-dialog';
import { injectDisguiseLedger, injectReachableDisguises, injectWearDisguise } from './wearing-data';

/** A seat as the dialog names it: the real character's id and name. */
export type ChangeOfFaceSeat = NameCheckSeat;

/** `set` with `id` in it, or out of it. */
function withMember(set: ReadonlySet<string>, id: string, present: boolean): ReadonlySet<string> {
  const next = new Set(set);
  if (present) next.add(id);
  else next.delete(id);
  return next;
}

/**
 * "A Change of Face", the Salon's door to a seat's disguise: the port of
 * `DisguiseDialog` (`components/disguises/DisguiseDialog.tsx`). The Salon
 * mounts it, with `@if`, from the mask button on a participant card.
 *
 * It shows what the seat wears now and the seat's earlier wearings in this
 * chat, the disguises its character can reach (grouped by shelf, with search
 * and a preview), how the room shall hear of the change, who is in on it, and
 * the buttons that put a disguise on, change it, take it off, refresh it from
 * its file or let more seats in. Every change is one
 * `POST ?action=disguise`, which waits for a running turn chain (the dialog is
 * busy meanwhile) and is refused while an autonomous run is running.
 *
 * Names and faces in the dialog come from the chat's ledger; the seat itself
 * is the real character.
 */
@Component({
  selector: 'qt-change-of-face-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguisePortrait, DisguisePreview, Icon, Modal, ModalFooter, SegmentedRadioGroup, Spinner],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="A Change of Face"
      [subtitle]="subtitle()"
      maxWidth="3xl"
      [busy]="busy()"
      [dirty]="false"
      [showCloseButton]="true"
      testId="disguise-dialog"
      (closed)="closed.emit()"
    >
      @if (blockedReason()) {
        <div class="qt-alert qt-alert-warning text-sm mb-3" role="status">{{ blockedReason() }}</div>
      }
      @if (busy()) {
        <div class="qt-disguise-dialog-status mb-3" role="status">
          <qt-spinner svgClass="w-4 h-4" /> Waiting for the room to finish speaking…</div>
      }
      @if (refusal(); as words) {
        <div class="qt-alert qt-alert-error text-sm mb-3" role="alert">{{ words }}</div>
      }

      <section class="qt-disguise-dialog-section" aria-labelledby="disguise-now-heading">
        <h3 id="disguise-now-heading" class="qt-label">Wearing now</h3>
        <div class="qt-disguise-dialog-now">
          @if (current(); as worn) {
            <qt-disguise-portrait [url]="worn.portraitUrl" [size]="48" [name]="worn.name" />
            <div class="min-w-0">
              <div class="qt-disguise-name">{{ worn.name }}</div>
              <div class="qt-disguise-wearer-line">
                <qt-icon name="mask" class="w-3 h-3" /> {{ seat().name }}, in disguise since {{ date(worn.wearing.from) }}</div>
              @if (audienceLine(); as line) {
                <div class="qt-disguise-preview-facts">{{ line }}</div>
              }
            </div>
          } @else {
            <div class="qt-text-small">Their own face — no disguise at present.</div>
          }
        </div>
        @if (earlier().length > 0) {
          <div class="qt-disguise-dialog-history" role="group" aria-label="Earlier disguises in this chat">
            <span class="qt-label">Earlier in this chat:</span>
            @for (wearing of earlier(); track wearing.disguiseId + ':' + wearing.from) {
              <span>{{ wearing.snapshot.name }} — {{ date(wearing.from) }} to {{ date(wearing.to) }}</span>
            }
          </div>
        }
      </section>

      <div class="qt-disguise-dialog-columns">
        <section class="qt-disguise-dialog-section" aria-labelledby="disguise-shelves-heading">
          <h3 id="disguise-shelves-heading" class="qt-label">The disguises within reach</h3>
          <input
            type="search"
            class="qt-input w-full"
            placeholder="Search by name or alias"
            aria-label="Search disguises"
            [value]="search()"
            (input)="search.set($any($event.target).value)"
          />
          <div class="qt-disguise-dialog-shelves">
            @if (reach.loading()) {
              <div class="qt-disguise-dialog-status">
                <qt-spinner svgClass="w-4 h-4" /> Rummaging through the dressing room…</div>
            } @else {
              @for (shelf of shelves(); track shelf.key) {
                <div role="group" [attr.aria-label]="shelf.label">
                  <div class="qt-disguise-dialog-shelf-heading">{{ shelf.label }}</div>
                  @for (one of shelf.disguises; track one.key) {
                    <button
                      type="button"
                      class="qt-disguise-choice"
                      [attr.aria-pressed]="selectedKey() === one.key"
                      (click)="selectedKey.set(one.key)"
                      [disabled]="busy()"
                    >
                      <qt-disguise-portrait [url]="one.portrait" [size]="28" [name]="one.name" />
                      <span class="min-w-0 flex-1 truncate">{{ one.name }}</span>
                      @if (one.worn) {
                        <span class="qt-badge-secondary text-xs">Worn now</span>
                      }
                    </button>
                  }
                </div>
              } @empty {
                <div class="qt-text-small">{{
                  search() ? 'No disguise answers to that.' : 'Not a single disguise within reach. Make one in the library.'
                }}</div>
              }
            }
          </div>
        </section>

        <section class="qt-disguise-dialog-section" aria-label="The chosen disguise">
          @if (selected(); as disguise) {
            <qt-disguise-preview
              [disguise]="disguise"
              [heldLetters]="heldMail.loading() ? null : heldMail.letters().length"
              [impostorOf]="nameCheck().impostorOf"
              [nameInRoom]="nameCheck().inRoom"
            />
          } @else {
            <div class="qt-text-small">Choose a disguise to see who the room would meet.</div>
          }
        </section>
      </div>

      <section class="qt-disguise-dialog-section" aria-labelledby="disguise-announce-heading">
        <h3 id="disguise-announce-heading" class="qt-label">How shall the room hear of it?</h3>
        <qt-segmented-radio-group
          class="flex flex-wrap"
          ariaLabel="How shall the room hear of it?"
          [options]="announceOptions"
          [value]="announce()"
          [optionClass]="optionClass"
          [disabled]="disabled()"
          (selected)="announce.set($event)"
        />
      </section>

      @if (announce() !== 'reveal' && otherSeats().length > 0) {
        <section class="qt-disguise-dialog-section" aria-labelledby="disguise-audience-heading">
          <h3 id="disguise-audience-heading" class="qt-label">Who is in on it?</h3>
          <div class="qt-disguise-dialog-audience">
            @for (other of audience(); track other.participantId) {
              <label [attr.for]="'disguise-in-on-it-' + other.participantId" class="qt-choice-label">
                <input
                  [id]="'disguise-in-on-it-' + other.participantId"
                  type="checkbox"
                  class="qt-checkbox"
                  [checked]="other.ticked"
                  [disabled]="disabled() || (other.already && !changing())"
                  (change)="tick(other.participantId, $any($event.target).checked)"
                />
                <span>{{ other.shownName }}</span>
                @if (other.already) {
                  <span class="qt-text-xs">already knows</span>
                }
              </label>
            }
          </div>
        </section>
      }

      @if (offersDress()) {
        <label class="qt-choice-label mb-2">
          <input
            type="checkbox"
            class="qt-checkbox"
            [checked]="dress()"
            [disabled]="disabled()"
            (change)="dress.set($any($event.target).checked)"
          />Dress the part</label>
      }
      @if (offersChangeBack()) {
        <label class="qt-choice-label mb-2">
          <input
            type="checkbox"
            class="qt-checkbox"
            [checked]="changeBack()"
            [disabled]="disabled()"
            (change)="changeBack.set($any($event.target).checked)"
          />Change back (when taking it off)</label>
      }
      @if (shownName() !== seat().name) {
        <span class="sr-only">{{ seat().name }} is disguised as {{ shownName() }}.</span>
      }

      <ng-container qtModalFooter>
        <div class="qt-disguise-dialog-actions">
          <button
            type="button"
            class="qt-button qt-button-ghost mr-auto"
            (click)="library.open({ characterId: seat().characterId, chatId: chatId() })"
            [disabled]="busy()"
          >Manage Disguises…</button>
          @if (current()) {
            <button type="button" class="qt-button qt-button-secondary" (click)="send('refresh')" [disabled]="disabled()">Refresh from the File</button>
            @if (announce() !== 'reveal') {
              <button
                type="button"
                class="qt-button qt-button-secondary"
                (click)="send('set-audience')"
                [disabled]="disabled() || newcomers().length === 0"
                [attr.title]="newcomers().length > 0 ? null : 'Tick someone who is not yet in on it'"
              >Let Them In</button>
            }
            <button type="button" class="qt-button qt-button-secondary" (click)="send('take-off')" [disabled]="disabled()">Take It Off</button>
            <button
              type="button"
              class="qt-button qt-button-primary"
              (click)="send('change')"
              [disabled]="disabled() || !changing() || !!nameCheck().inRoom"
            >Change</button>
          } @else {
            <button
              type="button"
              class="qt-button qt-button-primary"
              (click)="send('put-on')"
              [disabled]="disabled() || !selected() || !!nameCheck().inRoom"
            >Put It On</button>
          }
        </div>
      </ng-container>
    </qt-modal>`,
})
export class ChangeOfFaceDialog {
  readonly chatId = input.required<string>();
  /** The chat's project, whose shelf the seat can reach. */
  readonly projectId = input<string | null>(null);
  /** The seat whose face changes. */
  readonly seat = input.required<ChangeOfFaceSeat>();
  /** The other seats present (for "Who is in on it?" and the name check). */
  readonly otherSeats = input.required<readonly ChangeOfFaceSeat[]>();
  /** Set while nothing may change (an autonomous run is running): the reason. */
  readonly blockedReason = input<string | null>(null);

  readonly closed = output<void>();

  protected readonly library = inject(DisguisesDialog);
  protected readonly announceOptions = ANNOUNCE_OPTIONS;
  protected readonly optionClass = segmentedButtonClass('sm');
  protected readonly date = (value: string | null): string => formatDate(value);

  protected readonly search = signal('');
  protected readonly selectedKey = signal<string | null>(null);
  protected readonly announce = signal<DisguiseAnnounce>('swap');
  private readonly inOnIt = signal<ReadonlySet<string>>(new Set());
  /** Seats already in on the present face that the operator unticked for a change. */
  private readonly leftOut = signal<ReadonlySet<string>>(new Set());
  protected readonly dress = signal(true);
  protected readonly changeBack = signal(true);
  protected readonly refusal = signal<string | null>(null);

  // ---- what the seat wears ----------------------------------------------------

  private readonly ledger = injectDisguiseLedger(() => this.chatId());
  private readonly overlay = this.ledger.overlay;
  protected readonly current = computed(() => this.overlay().disguiseAt(this.seat().participantId));
  protected readonly shownName = computed(() => this.current()?.name ?? this.seat().name);
  protected readonly earlier = computed(() =>
    this.overlay()
      .ledger.wearingsOf(this.seat().participantId)
      .filter((wearing) => wearing.to !== null)
      .reverse(),
  );
  private readonly currentAudience = computed(() => {
    const worn = this.current();
    return worn ? this.overlay().ledger.audience(worn.wearing) : null;
  });
  protected readonly subtitle = computed(() => {
    const { name } = this.seat();
    const worn = this.current();
    return worn ? `${name}, presently going about as ${worn.name}` : `${name}, as themself`;
  });
  protected readonly audienceLine = computed(() => {
    const audience = this.currentAudience();
    if (!audience) return null;
    if (audience.everyone) return 'Everyone is in on it.';
    if (audience.seats.size === 0) return 'Nobody else is in on it.';
    const names = this.otherSeats()
      .filter((other) => audience.seats.has(other.participantId))
      .map((other) => this.overlay().shownName(other.participantId, other.name));
    return `In on it: ${names.join(', ')}`;
  });

  // ---- what it could wear -----------------------------------------------------

  protected readonly reach = injectReachableDisguises(
    () => this.seat().characterId,
    () => ({ projectId: this.projectId(), chatId: this.chatId() }),
  );
  protected readonly shelves = computed(() => {
    const term = foldName(this.search());
    const wornId = this.current()?.wearing.disguiseId;
    const matching = this.reach
      .disguises()
      .filter((disguise) => !term || [disguise.name, ...disguise.aliases].some((name) => foldName(name).includes(term)));
    return groupDisguisesByShelf(matching).map((shelf) => ({
      key: shelf.key,
      label: disguiseOriginLabel(shelf.origin) ?? shelf.origin.name,
      disguises: shelf.disguises.map((disguise) => ({
        key: choiceKey(disguise),
        name: disguise.name,
        portrait: disguisePortraitUrl(disguise.imageFileId),
        worn: disguise.id === wornId,
      })),
    }));
  });
  protected readonly selected = computed(
    () => this.reach.disguises().find((disguise) => choiceKey(disguise) === this.selectedKey()) ?? null,
  );
  private readonly selectedIsWorn = computed(() => {
    const disguise = this.selected();
    const worn = this.current();
    return Boolean(disguise && worn && disguise.id === worn.wearing.disguiseId);
  });
  protected readonly heldMail = injectDisguiseHeldMail(
    () => {
      const disguise = this.selected();
      return disguise ? containerOfDisguiseOrigin(disguise.origin, GENERAL_DISGUISE_CONTAINER) : null;
    },
    () => this.selected()?.id ?? null,
  );

  // The name check, before anything is sent.
  private readonly characters = injectCharactersList<NameCheckCharacter>();
  protected readonly nameCheck = computed(() =>
    checkDisguiseName(this.selected(), {
      seat: this.seat(),
      otherSeats: this.otherSeats(),
      nameAt: (participantId) => this.overlay().nameAt(participantId),
      characters: this.characters.data() ?? [],
    }),
  );

  // ---- who is in on it --------------------------------------------------------

  /**
   * Choosing another face makes the boxes describe the new wearing: those in
   * on the present one stay ticked but may be unticked. Otherwise they can
   * only let more seats in, and knowledge cannot be taken back.
   */
  protected readonly changing = computed(() => Boolean(this.current() && this.selected() && !this.selectedIsWorn()));
  protected readonly audience = computed(() =>
    this.otherSeats().map((other) => {
      const already = this.alreadyIn(other.participantId);
      return {
        participantId: other.participantId,
        shownName: this.overlay().shownName(other.participantId, other.name),
        already,
        ticked: this.changing() ? this.isInOnIt(other.participantId) : already || this.inOnIt().has(other.participantId),
      };
    }),
  );
  /** The seats ticked that are not in on the present face yet. */
  protected readonly newcomers = computed(() =>
    this.otherSeats()
      .map((other) => other.participantId)
      .filter((id) => this.inOnIt().has(id) && !this.alreadyIn(id)),
  );

  private alreadyIn(participantId: string): boolean {
    const audience = this.currentAudience();
    return audience ? audience.everyone || audience.seats.has(participantId) : false;
  }

  private isInOnIt(participantId: string): boolean {
    return this.inOnIt().has(participantId) || (this.alreadyIn(participantId) && !this.leftOut().has(participantId));
  }

  protected tick(participantId: string, on: boolean): void {
    if (this.alreadyIn(participantId)) this.leftOut.update((set) => withMember(set, participantId, !on));
    else this.inOnIt.update((set) => withMember(set, participantId, on));
  }

  // ---- the change ---------------------------------------------------------------

  protected readonly offersDress = computed(() => {
    const disguise = this.selected();
    return Boolean(disguise && disguise.outfit.length > 0 && !this.selectedIsWorn());
  });
  protected readonly offersChangeBack = computed(() => this.current()?.wearing.outfitEntryBefore != null);

  private readonly wear = injectWearDisguise(this.chatId, {
    onDone: () => {
      this.refusal.set(null);
      this.closed.emit();
    },
    onRefused: (words) => this.refusal.set(words),
  });
  protected readonly busy = computed(() => this.wear.isPending());
  protected readonly disabled = computed(() => this.busy() || Boolean(this.blockedReason()));

  private knownToForSend(op: 'put-on' | 'change'): string[] | undefined {
    if (this.announce() === 'reveal') return undefined;
    const seats = this.otherSeats()
      .map((other) => other.participantId)
      .filter((id) => (op === 'change' ? this.isInOnIt(id) : this.inOnIt().has(id)));
    return seats.length > 0 ? seats : undefined;
  }

  protected send(op: DisguiseOp): void {
    this.refusal.set(null);
    const body: DisguiseRequestBody = { participantId: this.seat().participantId, op };
    if (op === 'put-on' || op === 'change') {
      const disguise = this.selected();
      if (!disguise) return;
      body.disguise = { mountPointId: disguise.mountPointId, path: disguise.path };
      body.announce = this.announce();
      const knownTo = this.knownToForSend(op);
      if (knownTo) body.knownTo = knownTo;
      if (disguise.outfit.length > 0) body.dress = this.dress();
    } else if (op === 'take-off') {
      body.announce = this.announce();
      if (this.offersChangeBack()) body.changeBack = this.changeBack();
    } else if (op === 'set-audience') {
      const newcomers = this.newcomers();
      if (newcomers.length === 0) return;
      body.knownTo = newcomers;
    }
    this.wear.mutate(body);
  }
}
