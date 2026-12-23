import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';

import type { OutcomeState, When } from '@/lib/pascal/custom-tool.types';
import { formatValue } from '@/lib/pascal/expressions';
import type { InterventionDecisionInput, InterventionOverrides } from '@/lib/pascal/intervention/overrides';
import { describeSpan } from '@/lib/pascal/intervention/spans';
import type { InterventionEffectView, InterventionHoldView, InterventionPreview } from '@/lib/pascal/intervention/view';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { CONSULT_NOT_POSED, literalFrom, summarizeWhen, unpin } from '@/lib/ui/custom-tools/intervention';
import { coerceParamValues, type CustomToolParameterSpec, type ParameterFormValues } from '@/lib/ui/custom-tools/params-form';

import { previewHeldRoll, reaskHeldRoll, resolveHeldRoll } from '../../data/salon-staff';
import { CustomToolParamsForm } from '../../ui/custom-tool-params-form';
import { Modal, ModalFooter } from '../../ui/modal';
import { ShownValue } from '../../ui/shown-value';
import { ToastService } from '../../ui/toast.service';
import { SalonSession } from '../salon/salon-session';
import { SalonSlot } from '../salon/salon-slot';
import { HeldNumber, HeldSection } from './held-roll-pieces';

const PREVIEW_DEBOUNCE_MS = 300;
const STATES: OutcomeState[] = ['success', 'partial', 'failure', 'info'];
const PRESENTATION = ['visibility', 'announcer', 'title', 'chipLabel'] as const;

type Pins = InterventionOverrides;
type EffectPin = NonNullable<Pins['effects']>[string];

/**
 * One roll, dealt and not yet shown: the operator may change what the tool's
 * author allows, then deal it, let it stand as rolled, or sweep it away. The
 * port of `HeldRun`, in `CustomToolInterventionDialog`.
 *
 * Nothing is worked out here: each change is a pin, sent to the server, and
 * what comes back is what is shown, and what is dealt. Nobody at the table is
 * told.
 */
@Component({
  selector: 'qt-held-roll-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CustomToolParamsForm, HeldNumber, HeldSection, Modal, ModalFooter, SalonSlot, ShownValue],
  host: { class: 'contents' },
  template: `
    <!-- A held roll waits for an answer: it cannot be dismissed without one. -->
    <qt-modal [title]="'Pascal holds: ' + dealt().title" maxWidth="2xl" [closeOnClickOutside]="false" [closeOnEscape]="false" [dirty]="false">
      <!-- A gap, not space-y: the log's hosts are display: contents, which a margin does not reach. -->
      <div class="qt-intervention flex flex-col gap-4" data-testid="custom-tool-intervention">
        <p class="text-sm qt-text-secondary">
          {{ reached() }}. The cards are dealt but not yet shown — adjust what you like, then deal it. No one at the table will know you touched the deck.
          @if (waiting() > 0) {
            <span class="qt-intervention-queue"> {{ waiting() }} more waiting.</span>
          }
        </p>
        <!-- An oracle that looks things up can be minutes about it. -->
        @if (asking()) {
          <qt-salon-slot piece="agent-run-log" [with]="{ variant: 'inline' }" />
        }

        @if (hold().eligible.params.length > 0) {
          <qt-held-section title="Parameters" [changed]="pins().params !== undefined" [dealt]="dealtParams()" (undone)="undo('params')">
            <qt-custom-tool-params-form
              layout="stacked"
              [parameters]="parameters()"
              [values]="paramValues()"
              [idPrefix]="'intervention-' + hold().id"
              (changed)="pinParam($event.name, $event.value)"
            />
            @if (preview().clampedParams.length > 0) {
              <p class="qt-intervention-note">Held to the declared bounds: {{ preview().clampedParams.join(', ') }}.</p>
            }
          </qt-held-section>
        }

        @if (allows('roll')) {
          <qt-held-section
            title="The roll"
            [changed]="pins().roll !== undefined || pins().dice !== undefined"
            [dealt]="dealt().rollForm === 'dice' ? dealt().diceBreakdown : figure(dealt().raw)"
            (undone)="undo('roll', 'dice')"
          >
            @if (run().rollForm === 'dice') {
              <div class="flex flex-wrap gap-2 items-center">
                @for (face of faces(); track $index) {
                  <input
                    #die
                    type="number"
                    class="qt-input w-16"
                    min="1"
                    [max]="hold().definition.diceSides ?? null"
                    [attr.aria-label]="'Die ' + ($index + 1)"
                    [qtShownValue]="face + ''"
                    (input)="pinDie($index, die.value)"
                  />
                }
                <span class="text-xs qt-text-secondary">{{ run().diceBreakdown }}</span>
              </div>
            } @else {
              <qt-held-number label="Raw draw" [value]="pins().roll ?? run().raw" (changed)="pin({ roll: $event })" />
            }
            <p class="text-xs qt-text-secondary" data-testid="intervention-roll-span">{{ rollSpan() }}</p>
          </qt-held-section>
        }

        @if (allows('value') && run().rollForm === 'range') {
          <qt-held-section title="The value" [changed]="pins().value !== undefined" [dealt]="figure(dealt().value)" (undone)="undo('value')">
            <qt-held-number label="Value after modifiers" [value]="pins().value ?? run().value" (changed)="pin({ value: $event })" />
            <p class="text-xs qt-text-secondary" data-testid="intervention-value-span">After the modifiers, it comes to {{ span(run().valueSpan) }}.</p>
          </qt-held-section>
        }

        @if (hold().definition.hasLlm && (allows('llmPrompt') || allows('llmAnswer'))) {
          <qt-held-section
            title="The consult"
            [changed]="pins().llmPrompt !== undefined || pins().llmAnswer !== undefined"
            [dealt]="consults().length > 1 ? 'asked ' + consults().length + ' times' : undefined"
            (undone)="undo('llmPrompt', 'llmAnswer')"
          >
            @if (allows('llmPrompt')) {
              <label class="block">
                <span class="text-xs qt-text-secondary">Prompt</span>
                <textarea
                  #promptField
                  class="qt-textarea w-full font-mono text-xs"
                  rows="4"
                  [qtShownValue]="pins().llmPrompt ?? preview().promptNow ?? ''"
                  (input)="pinText('llmPrompt', promptField.value)"
                ></textarea>
              </label>
            }
            @if (allows('llmAnswer')) {
              <div class="space-y-1">
                <label class="flex items-center gap-2 text-xs">
                  <input #answered type="checkbox" [checked]="answer()?.ok ?? false" (change)="pin({ llmAnswer: { ok: answered.checked, output: answer()?.output ?? '' } })" />
                  The oracle answered
                </label>
                <textarea
                  #answerField
                  aria-label="Answer"
                  class="qt-textarea w-full text-sm"
                  rows="3"
                  [qtShownValue]="answer()?.output ?? ''"
                  (input)="pin({ llmAnswer: { ok: answer()?.ok ?? true, output: answerField.value } })"
                ></textarea>
              </div>
            }
            <div class="flex items-center gap-2">
              <button type="button" class="qt-button qt-button-secondary" [disabled]="asking() || settling()" (click)="reask()">{{ asking() ? 'Asking…' : 'Re-ask' }}</button>
              @if (notPosed()) {
                <span class="qt-intervention-note">{{ notPosedWords }}</span>
              } @else if (preview().staleAnswer) {
                <span class="qt-intervention-note">This answer was given to a different question.</span>
              }
            </div>
          </qt-held-section>
        }

        @if (allows('outcome')) {
          <qt-held-section title="The outcome" [changed]="pins().outcomeIndex !== undefined" [dealt]="'row ' + (dealt().outcomeIndex + 1)" (undone)="undo('outcomeIndex')">
            <ol class="space-y-1">
              @for (outcome of hold().definition.outcomes; track $index) {
                <li>
                  <button
                    type="button"
                    [class]="'qt-intervention-row qt-pascal-result qt-pascal-result--' + outcome.state"
                    [class.qt-intervention-row--winning]="$index === run().outcomeIndex"
                    [attr.aria-pressed]="$index === run().outcomeIndex"
                    (click)="pin({ outcomeIndex: $index })"
                  >
                    <span class="font-mono text-xs">{{ $index + 1 }}.</span>&ngsp;<span class="text-xs">{{ when(outcome.when) }}</span>&ngsp;<span class="text-xs qt-text-secondary">→ {{ outcome.state }}</span>
                  </button>
                </li>
              }
            </ol>
          </qt-held-section>
        }

        @if (hold().definition.hasLlm && !(allows('llmPrompt') || allows('llmAnswer'))) {
          <!-- The author hid the consult, but a change may still have altered what it would be asked. -->
          <qt-held-section title="The oracle">
            <div class="flex flex-wrap items-center gap-2" data-testid="intervention-hidden-consult">
              <button type="button" class="qt-button qt-button-secondary" [disabled]="asking() || settling()" (click)="reask()">{{ asking() ? 'Asking…' : 'Re-ask' }}</button>
              @if (notPosed()) {
                <span class="qt-intervention-note">{{ notPosedWords }}</span>
              } @else if (preview().staleAnswer) {
                <span class="qt-intervention-note">Your changes have altered what the oracle would be asked; its answer was given to a different question.</span>
              } @else {
                <span class="text-xs qt-text-secondary">The oracle’s answer still fits the question.</span>
              }
              @if (consults().length > 1) {
                <span class="text-xs qt-text-secondary">Asked {{ consults().length }} times.</span>
              }
            </div>
          </qt-held-section>
        }

        @if (allows('message')) {
          <qt-held-section title="The message" [changed]="pins().message !== undefined" (undone)="undo('message')">
            <textarea
              #messageField
              aria-label="Message"
              class="qt-textarea w-full text-sm"
              rows="3"
              [qtShownValue]="pins().message ?? run().message"
              (input)="pinText('message', messageField.value)"
            ></textarea>
          </qt-held-section>
        }

        @if (allows('state')) {
          <qt-held-section title="The verdict" [changed]="pins().state !== undefined" [dealt]="dealt().state" (undone)="undo('state')">
            <select #stateField aria-label="State" class="qt-select" (change)="pinState(stateField.value)">
              @for (state of states; track state) {
                <option [value]="state" [selected]="state === (pins().state ?? run().state)">{{ state }}</option>
              }
            </select>
          </qt-held-section>
        }

        @if (hold().eligible.effects.length > 0) {
          <qt-held-section title="Consequences" [changed]="pins().effects !== undefined" (undone)="undo('effects')">
            <ul class="space-y-2">
              @for (effect of effects(); track effect.index) {
                <li class="qt-intervention-effect">
                  <div class="flex flex-wrap items-center gap-2 text-sm">
                    <span class="font-mono text-xs">{{ effect.label }}</span>
                    <span class="text-xs qt-text-secondary">{{ effect.fired ? 'fires' : 'does not fire' + (effect.skipped ? ' (' + effect.skipped + ')' : '') }}</span>
                    <select #modeField class="qt-select ml-auto" [attr.aria-label]="nameOf(effect, 'mode')" (change)="setMode(effect, modeField.value)">
                      <option value="auto" [selected]="modeOf(effect) === 'auto'">Auto</option>
                      <option value="on" [selected]="modeOf(effect) === 'on'">On</option>
                      <option value="off" [selected]="modeOf(effect) === 'off'">Off</option>
                    </select>
                  </div>
                  @if (effect.fired) {
                    @switch (effect.kind) {
                      @case ('write') {
                        <input
                          #valueField
                          class="qt-input w-full mt-1 font-mono text-xs"
                          [attr.aria-label]="nameOf(effect, 'value')"
                          [qtShownValue]="'' + (pinOf(effect)?.value ?? effect.value ?? '')"
                          (input)="pinEffect(effect, { value: literal(valueField.value) })"
                        />
                      }
                      @case ('log') {
                        <textarea
                          #logField
                          class="qt-textarea w-full mt-1 text-xs"
                          rows="2"
                          [attr.aria-label]="nameOf(effect, 'log line')"
                          [qtShownValue]="pinOf(effect)?.log ?? effect.log ?? ''"
                          (input)="pinEffect(effect, { log: logField.value })"
                        ></textarea>
                      }
                      @case ('file') {
                        <input
                          #titleField
                          class="qt-input w-full mt-1 text-xs"
                          [attr.aria-label]="nameOf(effect, 'filing title')"
                          [qtShownValue]="pinOf(effect)?.title ?? effect.title ?? ''"
                          (input)="pinEffect(effect, { title: titleField.value })"
                        />
                        <textarea
                          #contentField
                          class="qt-textarea w-full mt-1 text-xs"
                          rows="4"
                          [attr.aria-label]="nameOf(effect, 'filing content')"
                          [qtShownValue]="pinOf(effect)?.content ?? effect.content ?? ''"
                          (input)="pinEffect(effect, { content: contentField.value })"
                        ></textarea>
                      }
                    }
                    @if (effect.kind === 'wardrobe' || effect.kind === 'inventory') {
                      <textarea
                        #itemsField
                        class="qt-textarea w-full mt-1 text-xs"
                        rows="2"
                        [attr.aria-label]="nameOf(effect, 'items')"
                        [qtShownValue]="(pinOf(effect)?.items ?? effect.items ?? []).join('\\n')"
                        (input)="pinEffect(effect, { items: itemsField.value.split('\\n') })"
                      ></textarea>
                    }
                  }
                </li>
              }
            </ul>
          </qt-held-section>
        }

        @if (presentable()) {
          <qt-held-section title="Presentation" [changed]="presentationChanged()" (undone)="undo('visibility', 'announcer', 'title', 'chipLabel')">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              @if (allows('visibility')) {
                <label class="text-xs">
                  <span class="qt-text-secondary">Heard by</span>
                  <select #heardBy class="qt-select w-full" (change)="pin({ visibility: heardBy.value === 'whisper' ? 'whisper' : 'public' })">
                    <option value="public" [selected]="(pins().visibility ?? run().visibility) === 'public'">The whole table</option>
                    <option value="whisper" [selected]="(pins().visibility ?? run().visibility) === 'whisper'">A whisper</option>
                  </select>
                </label>
              }
              @if (allows('announcer') && hold().hasCharacter) {
                <label class="text-xs">
                  <span class="qt-text-secondary">Announced by</span>
                  <select #announcedBy class="qt-select w-full" (change)="pin({ announcer: announcedBy.value === 'character' ? 'character' : 'pascal' })">
                    <option value="pascal" [selected]="(pins().announcer ?? run().announcer) === 'pascal'">Pascal</option>
                    <option value="character" [selected]="(pins().announcer ?? run().announcer) === 'character'">{{ hold().characterName ?? 'The character' }}</option>
                  </select>
                </label>
              }
              @if (allows('title')) {
                <label class="text-xs">
                  <span class="qt-text-secondary">Title</span>
                  <input #runTitle class="qt-input w-full" [qtShownValue]="pins().title ?? run().title" (input)="pinText('title', runTitle.value)" />
                </label>
              }
              @if (allows('chipLabel')) {
                <label class="text-xs">
                  <span class="qt-text-secondary">Chip label</span>
                  <input #chip class="qt-input w-full" [qtShownValue]="pins().chipLabel ?? run().chipLabel ?? ''" (input)="pinText('chipLabel', chip.value)" />
                </label>
              }
            </div>
          </qt-held-section>
        }

        @if (preview().warnings.length > 0) {
          <ul class="qt-intervention-note space-y-1">
            @for (warning of preview().warnings; track warning) {
              <li>{{ warning }}</li>
            }
          </ul>
        }

        <div>
          <h3 class="text-xs uppercase tracking-wide qt-text-secondary mb-1">
            As it will be announced{{ changes() > 0 ? ' — ' + changes() + ' change' + (changes() === 1 ? '' : 's') + ' pinned' : '' }}
          </h3>
          <div [class]="'qt-pascal-result qt-pascal-result--' + run().state" data-testid="intervention-preview">
            <div class="text-xs font-semibold">{{ announcement() }}</div>
            <div class="text-sm whitespace-pre-wrap">{{ run().message }}</div>
          </div>
        </div>
      </div>

      <ng-container qtModalFooter>
        <div class="flex flex-wrap items-center justify-end gap-2 w-full">
          @if (sweeping()) {
            <span class="text-sm qt-text-secondary mr-auto">Sweep the cards away? Nothing is announced and nothing changes.</span>
            <button type="button" class="qt-button qt-button-secondary" [disabled]="settling()" (click)="sweeping.set(false)">Keep the table</button>
            <button type="button" class="qt-button qt-button-primary" [disabled]="settling()" (click)="resolve({ kind: 'veto' })">Set it aside</button>
          } @else {
            <button type="button" class="qt-button qt-button-secondary mr-auto" [disabled]="settling()" (click)="sweeping.set(true)">Set the table aside</button>
            <button type="button" class="qt-button qt-button-secondary" [disabled]="settling()" (click)="resolve({ kind: 'as-rolled' })">As rolled</button>
            <button type="button" class="qt-button qt-button-primary" [disabled]="settling() || previewing()" (click)="resolve({ kind: 'deal', overrides: pins() })">Deal it</button>
          }
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class HeldRollDialog {
  readonly hold = input.required<InterventionHoldView>();
  /** How many more wait behind it. */
  readonly waiting = input(0);
  /** Reads the holds again once this one is answered. */
  readonly settled = input.required<() => Promise<unknown>>();

  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  protected readonly states = STATES;
  protected readonly notPosedWords = CONSULT_NOT_POSED;
  protected readonly figure = formatValue;
  protected readonly span = describeSpan;
  protected readonly when = (when: When): string => summarizeWhen(when);
  protected readonly literal = literalFrom;

  /** What the operator has changed. */
  protected readonly pins = signal<Pins>({});
  private readonly answered = signal<InterventionPreview | null>(null);
  private readonly newConsults = signal<InterventionHoldView['consults'] | null>(null);
  /**
   * The oracle has been asked again. From then the roll is dealt with its
   * newest answer, so the run as first dealt no longer describes it, even with
   * nothing pinned (#244).
   */
  private readonly reasked = signal(false);
  protected readonly asking = signal(false);
  protected readonly previewing = signal(false);
  protected readonly settling = signal(false);
  protected readonly sweeping = signal(false);
  /** The last question put to the server: an answer to an earlier one is not shown over it. */
  private question = 0;

  protected readonly consults = computed(() => this.newConsults() ?? this.hold().consults);
  protected readonly changes = computed(() => Object.keys(this.pins()).length);
  protected readonly preview = computed(() =>
    this.changes() === 0 && !this.reasked() ? this.hold().baseline : (this.answered() ?? this.hold().baseline),
  );
  protected readonly run = computed(() => this.preview().run);
  protected readonly dealt = computed(() => this.hold().baseline.run);

  private readonly allowed = computed(() => new Set<string>(this.hold().eligible.fields));
  protected allows(field: string): boolean {
    return this.allowed().has(field);
  }
  protected readonly presentable = computed(() => PRESENTATION.some((field) => this.allows(field)));
  protected readonly presentationChanged = computed(() => PRESENTATION.some((field) => this.pins()[field] !== undefined));

  protected readonly reached = computed(() => {
    const { entrance, triggerPhrase, characterName } = this.hold();
    return entrance === 'trigger' ? `overheard: “${triggerPhrase ?? ''}”` : `called by ${characterName || 'a character'}`;
  });
  protected readonly faces = computed(() => this.pins().dice ?? this.run().diceRolls ?? []);
  protected readonly rollSpan = computed(() => {
    const run = this.run();
    const sides = this.hold().definition.diceSides;
    return run.rollForm === 'dice'
      ? `${run.notation ?? 'The dice'} can come to ${describeSpan(run.rollSpan)}${sides ? `, each die 1 to ${sides}` : ''}.`
      : `The table draws ${describeSpan(run.rollSpan)}.`;
  });
  protected readonly answer = computed(() => this.pins().llmAnswer ?? this.run().llm);
  /** Nothing in the run reads the answer, so the question was never put. */
  protected readonly notPosed = computed(() => !!this.run().llmSkipped && !this.run().llm && this.pins().llmAnswer === undefined);
  protected readonly effects = computed(() => this.run().effects.filter((effect) => this.hold().eligible.effects.includes(effect.index)));
  protected readonly announcement = computed(() => {
    const { chipLabel, title, visibility, announcer } = this.run();
    const { characterName } = this.hold();
    return `${chipLabel ?? title}${visibility === 'whisper' ? ' · whispered' : ''}${announcer === 'character' && characterName ? ` · in ${characterName}'s voice` : ''}`;
  });

  /** The declared parameters that may be changed, each starting from what the run resolved it to. */
  protected readonly parameters = computed(() => {
    const { eligible, definition } = this.hold();
    const specs: Record<string, CustomToolParameterSpec> = {};
    for (const name of eligible.params) {
      const declared = definition.parameters[name];
      if (declared) specs[name] = { ...declared, default: this.dealt().params[name] ?? '' };
    }
    return specs;
  });
  protected readonly paramValues = computed(() => {
    const values: ParameterFormValues = {};
    for (const name of Object.keys(this.parameters())) {
      const current = this.pins().params?.[name] ?? this.run().params[name];
      values[name] = typeof current === 'boolean' ? current : String(current ?? '');
    }
    return values;
  });
  protected readonly dealtParams = computed(() =>
    Object.entries(this.dealt().params)
      .filter(([name]) => name in this.parameters())
      .map(([name, value]) => `${name} ${String(value)}`)
      .join(', '),
  );

  constructor() {
    effect((onCleanup) => {
      const pins = this.pins();
      if (Object.keys(pins).length === 0 && !this.reasked()) return;
      const timer = setTimeout(() => void this.ask(pins), PREVIEW_DEBOUNCE_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected pin(change: Pins): void {
    this.pins.update((pins) => ({ ...pins, ...change }));
  }

  protected undo(...fields: Array<keyof Pins>): void {
    this.pins.update((pins) => fields.reduce<Pins>((rest, field) => unpin(rest, field), pins));
  }

  /** Text left empty is no change at all. */
  protected pinText(field: 'llmPrompt' | 'message' | 'title' | 'chipLabel', text: string): void {
    if (text) this.pin({ [field]: text });
    else this.undo(field);
  }

  protected pinState(state: string): void {
    this.pin({ state: state as OutcomeState });
  }

  protected pinDie(index: number, text: string): void {
    const face = Number(text);
    if (text.trim() === '' || !Number.isFinite(face)) return;
    this.pin({ dice: this.faces().map((other, at) => (at === index ? face : other)) });
  }

  protected pinParam(name: string, value: string | boolean): void {
    const parameters = this.parameters();
    const coerced = coerceParamValues(parameters, { ...this.paramValues(), [name]: value });
    this.pin({ params: { ...this.pins().params, [name]: coerced[name] } });
  }

  // --- the consequences -----------------------------------------------------------------

  protected pinOf(effect: InterventionEffectView): EffectPin | undefined {
    return this.pins().effects?.[String(effect.index)];
  }

  protected modeOf(effect: InterventionEffectView): EffectPin['mode'] {
    return this.pinOf(effect)?.mode ?? 'auto';
  }

  protected nameOf(effect: InterventionEffectView, what: string): string {
    return `Effect ${effect.index + 1} ${what}`;
  }

  protected pinEffect(effect: InterventionEffectView, fields: Partial<EffectPin>): void {
    const pin = { mode: this.modeOf(effect), ...this.pinOf(effect), ...fields };
    this.pin({ effects: { ...this.pins().effects, [String(effect.index)]: pin } });
  }

  protected setMode(effect: InterventionEffectView, mode: string): void {
    const pinned = this.pinOf(effect);
    if (mode !== 'auto' || !pinned || Object.keys(pinned).length > 1) {
      this.pinEffect(effect, { mode: mode as EffectPin['mode'] });
      return;
    }
    // Back to the table's own way, with nothing else changed: no pin at all.
    const rest = Object.fromEntries(Object.entries(this.pins().effects ?? {}).filter(([index]) => index !== String(effect.index)));
    if (Object.keys(rest).length > 0) this.pin({ effects: rest });
    else this.undo('effects');
  }

  // --- the server -------------------------------------------------------------------------

  private async ask(pins: Pins): Promise<void> {
    const question = ++this.question;
    this.previewing.set(true);
    try {
      const { preview } = await previewHeldRoll(this.session.chatId(), this.hold().id, pins);
      if (question === this.question) this.answered.set(preview);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Pascal could not reckon that change'));
    } finally {
      if (question === this.question) this.previewing.set(false);
    }
  }

  protected async reask(): Promise<void> {
    this.asking.set(true);
    try {
      const { preview, consults } = await reaskHeldRoll(this.session.chatId(), this.hold().id, untracked(this.pins));
      this.question += 1;
      this.previewing.set(false);
      // The fresh answer takes the place of one written by hand.
      this.undo('llmAnswer');
      this.reasked.set(true);
      this.newConsults.set(consults);
      this.answered.set(preview);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The oracle would not answer again'));
    } finally {
      this.asking.set(false);
    }
  }

  protected async resolve(decision: InterventionDecisionInput): Promise<void> {
    this.settling.set(true);
    try {
      await resolveHeldRoll(this.session.chatId(), this.hold().id, decision);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Pascal could not settle that roll'));
    }
    await this.settled()();
    this.settling.set(false);
  }
}
