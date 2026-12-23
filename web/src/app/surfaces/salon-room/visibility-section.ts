import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { qualifiesForTurnSkipping } from '@/lib/chat/turn-manager/client';
import { inheritOptionLabel, onOffText } from '@/lib/ui/salon/inherited-setting-label';

import { takenChoice } from '../../ui/taken-choice';
import { RoomControls } from '../salon/room-controls';
import { SalonSession } from '../salon/salon-session';
import { WebSearchProviderSelect } from '../settings-providers/web-search/web-search-provider-select';

const CADENCES = [3, 6, 9, 12, 15, 20, 25, 30, 40, 50];

/** The drawer's on/off switch: a pill with a sliding knob, and its words. */
@Component({
  selector: 'qt-drawer-switch',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex items-center justify-between' },
  template: `
    <span class="qt-text-secondary text-xs" [attr.title]="explained() ?? null">{{ label() }}</span>
    <button
      type="button"
      role="switch"
      class="relative inline-flex h-6 w-11 items-center rounded-full transition-colors"
      [class]="on() ? 'qt-bg-primary' : 'qt-toggle-off'"
      [attr.aria-checked]="on()"
      [attr.aria-label]="label()"
      [title]="tip()"
      (click)="toggled.emit()"
    >
      <span class="inline-block h-4 w-4 transform rounded-full qt-bg-toggle-knob transition-transform" [class]="on() ? 'translate-x-6' : 'translate-x-1'"></span>
    </button>
  `,
})
export class DrawerSwitch {
  readonly label = input.required<string>();
  readonly on = input.required<boolean>();
  readonly tip = input.required<string>();
  readonly explained = input<string>();
  readonly toggled = output<void>();
}

let nextId = 0;

/**
 * The drawer's Visibility: what is shown, what the characters may see of each
 * other, and the chat's own say over a setting it otherwise inherits, each
 * Inherit saying what it gives and where from. The port of `VisibilitySection`.
 */
@Component({
  selector: 'qt-visibility-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DrawerSwitch, WebSearchProviderSelect],
  host: { class: 'qt-chat-sidebar-section qt-chat-sidebar-section-visibility flex flex-col gap-3' },
  template: `
    <qt-drawer-switch
      label="All Whispers"
      [on]="session.showAllWhispers()"
      [tip]="session.showAllWhispers() ? 'Hide private whispers' : 'Show all whispers'"
      (toggled)="session.showAllWhispers.set(!session.showAllWhispers())"
    />
    <qt-drawer-switch
      label="Shared Vaults"
      [on]="!!chat()?.allowCrossCharacterVaultReads"
      [tip]="
        chat()?.allowCrossCharacterVaultReads
          ? 'Characters may read each other’s vaults (read-only) and the results are public to the chat. Click to lock.'
          : 'Each character’s vault is private; results from doc_* reads are whispered to the caller. Click to let them peek at each other’s dossiers.'
      "
      (toggled)="controls.toggleCrossCharacterVaultReads()"
    />
    @if (maySkip()) {
      <qt-drawer-switch
        class="pt-2 border-t qt-border-default"
        label="Turn Skipping"
        explained="When on, characters may pass a turn with a Host note when they have nothing to add, and the Skip button posts a Host note too. NULL/on is the default."
        [on]="skipping()"
        [tip]="skipping() ? 'Characters may pass their turn. Click to require everyone to speak.' : 'Every selected character must speak. Click to allow passing.'"
        (toggled)="controls.choose('turnSkippingEnabled', !skipping())"
      />
    }

    <div class="flex flex-col gap-2 pt-2 border-t qt-border-default">
      <span class="qt-text-secondary text-xs">Aurora's Core Whisper</span>
      <div class="flex items-center justify-between gap-2">
        <label [attr.for]="id + '-core-whisper-offering'" class="qt-text-secondary text-xs">Offering</label>
        <select
          #offering
          [id]="id + '-core-whisper-offering'"
          class="qt-select qt-select-sm"
          title="When does Aurora offer this chat's characters their own Core/ packet? Inherit defers to per-character and global settings."
          (change)="controls.choose('coreWhisperEnabled', toBoolean(takenChoice(offering, ofBoolean(chat()?.coreWhisperEnabled))))"
        >
          <option value="inherit" [selected]="(chat()?.coreWhisperEnabled ?? null) === null">{{ inherits().offering }}</option>
          <option value="on" [selected]="chat()?.coreWhisperEnabled === true">Always</option>
          <option value="off" [selected]="chat()?.coreWhisperEnabled === false">Never</option>
        </select>
      </div>
      <div class="flex items-center justify-between gap-2">
        <label [attr.for]="id + '-core-whisper-cadence'" class="qt-text-secondary text-xs">Cadence</label>
        <select
          #cadence
          [id]="id + '-core-whisper-cadence'"
          class="qt-select qt-select-sm"
          title="Assistant turns between periodic Core whispers in this chat. Inherit defers to the global default."
          (change)="setCadence(takenChoice(cadence, chat()?.coreWhisperInterval?.toString() ?? ''))"
        >
          <option value="" [selected]="(chat()?.coreWhisperInterval ?? null) === null">{{ inherits().cadence }}</option>
          @for (turns of cadences; track turns) {
            <option [value]="turns" [selected]="turns === chat()?.coreWhisperInterval">{{ turns }} turns</option>
          }
        </select>
      </div>
    </div>

    <div class="flex flex-col gap-2 pt-2 border-t qt-border-default">
      <div class="flex items-center justify-between gap-2">
        <label [attr.for]="id + '-thinking'" class="qt-text-secondary text-xs">Thinking</label>
        <select
          #thinking
          [id]="id + '-thinking'"
          class="qt-select qt-select-sm"
          title="Show reasoning models' chain-of-thought in this chat. Inherit defers to the global default. Display-only — never sent to any model."
          (change)="controls.choose('showThinking', toBoolean(takenChoice(thinking, ofBoolean(chat()?.showThinking))))"
        >
          <option value="inherit" [selected]="(chat()?.showThinking ?? null) === null">{{ inherits().thinking }}</option>
          <option value="on" [selected]="chat()?.showThinking === true">Show</option>
          <option value="off" [selected]="chat()?.showThinking === false">Hide</option>
        </select>
      </div>
    </div>

    <div class="flex flex-col gap-2 pt-2 border-t qt-border-default">
      <div class="flex items-center justify-between gap-2">
        <label [attr.for]="id + '-answer-confirmation'" class="qt-text-secondary text-xs">Answer Confirmation</label>
        <select
          #confirmation
          [id]="id + '-answer-confirmation'"
          class="qt-select qt-select-sm"
          title="Vet this chat's looked-up answers against what the character actually knew. Inherit defers to the project, then the global default."
          (change)="setConfirmation(takenChoice(confirmation, chat()?.answerConfirmationOverride ?? 'inherit'))"
        >
          <option value="inherit" [selected]="(chat()?.answerConfirmationOverride ?? null) === null">{{ inherits().confirmation }}</option>
          <option value="ON" [selected]="chat()?.answerConfirmationOverride === 'ON'">On</option>
          <option value="OFF" [selected]="chat()?.answerConfirmationOverride === 'OFF'">Off</option>
        </select>
      </div>
    </div>

    <div class="flex flex-col gap-2 pt-2 border-t qt-border-default">
      <div class="flex items-center justify-between gap-2">
        <label [attr.for]="id + '-web-search'" class="qt-text-secondary text-xs">Web Search</label>
        <qt-web-search-provider-select
          class="contents"
          selectClass="qt-select qt-select-sm"
          title="The provider the search_web tool uses in this chat. Inherit defers to the project, then the global setting. If it cannot run, the next one is tried. Native web search ignores this."
          [selectId]="id + '-web-search'"
          [value]="chat()?.webSearchProviderName"
          [inheritLabel]="searchInherits()"
          (chosen)="controls.choose('webSearchProviderName', $event)"
        />
      </div>
    </div>
  `,
})
export class VisibilitySection {
  protected readonly session = inject(SalonSession);
  protected readonly controls = inject(RoomControls);
  protected readonly chat = this.session.chat;
  protected readonly id = `qt-visibility-${++nextId}`;
  protected readonly cadences = CADENCES;
  protected readonly takenChoice = takenChoice;

  protected readonly maySkip = computed(() => this.session.isMultiChar() && qualifiesForTurnSkipping(this.session.participantsAsBase()));
  protected readonly skipping = computed(() => this.chat()?.turnSkippingEnabled !== false);

  protected readonly inherits = computed(() => {
    const from = this.chat()?.inheritedSettings;
    return {
      offering: inheritOptionLabel(from?.coreWhisperEnabled, onOffText(from?.coreWhisperEnabled?.value, 'always', 'never')),
      cadence: inheritOptionLabel(from?.coreWhisperInterval, `${from?.coreWhisperInterval?.value ?? ''} turns`),
      thinking: inheritOptionLabel(from?.showThinking, onOffText(from?.showThinking?.value, 'show', 'hide')),
      confirmation: inheritOptionLabel(from?.answerConfirmation, onOffText(from?.answerConfirmation?.value)),
    };
  });
  protected readonly searchInherits = computed(() => {
    const from = this.chat()?.inheritedSettings?.webSearchProvider;
    return (displayNameOf: (providerName: string) => string) => inheritOptionLabel(from, from?.value ? displayNameOf(from.value) : 'automatic');
  });

  protected ofBoolean(value: boolean | null | undefined): string {
    return value == null ? 'inherit' : value ? 'on' : 'off';
  }

  protected toBoolean(choice: string): boolean | null {
    return choice === 'inherit' ? null : choice === 'on';
  }

  protected setCadence(choice: string): void {
    void this.controls.choose('coreWhisperInterval', choice === '' ? null : parseInt(choice, 10));
  }

  protected setConfirmation(choice: string): void {
    void this.controls.choose('answerConfirmationOverride', choice === 'ON' || choice === 'OFF' ? choice : null);
  }
}
