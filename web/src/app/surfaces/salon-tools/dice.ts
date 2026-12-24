import { ChangeDetectionStrategy, Component, ElementRef, inject, input, signal, viewChild } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { DICE_TYPES, OTHER_OPTIONS, requestRngPendingResult, type RngRollType } from '@/lib/ui/salon/rng-request';

import { clickOutside } from '../../ui/click-outside';
import { Icon } from '../../ui/icon';
import { Tooltip } from '../../ui/tooltip';
import { SalonSession } from '../salon/salon-session';

let nextDiceId = 0;

/**
 * The dice in the composer's gutter. A roll is made at once and waits in the
 * composer as a chip, to go with the next line.
 *
 * What the button opens holds steppers and number fields beside its rolls, so
 * it is a group the button discloses and not a menu: Tab goes through it, and
 * Escape puts it away.
 */
@Component({
  selector: 'qt-salon-dice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Tooltip],
  host: { class: 'contents' },
  template: `
    <div class="relative" #menu>
      <qt-tooltip content="Random number generator">
        <button
          #toggleButton
          type="button"
          class="qt-composer-gutter-button"
          [attr.aria-controls]="open() ? id : null"
          aria-label="Random number generator"
          [attr.aria-expanded]="open()"
          [disabled]="disabled() || rolling()"
          (click)="toggle()"
        >
          @if (rolling()) {
            <svg class="w-5 h-5 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          } @else {
            <qt-icon name="dice" class="w-5 h-5" />
          }
        </button>
      </qt-tooltip>

      @if (open()) {
        <div class="absolute bottom-full left-0 mb-1 w-48 qt-card qt-shadow-lg rounded-lg border z-50" role="group" aria-label="Dice to roll" [id]="id">
          <div class="py-1">
            @for (die of dice; track die.sides) {
              <div class="flex items-center px-3 py-1.5 gap-2">
                <button
                  type="button"
                  class="flex-1 px-2 py-1.5 text-left text-sm hover:qt-bg-muted transition-colors disabled:opacity-50 rounded"
                  [disabled]="rolling()"
                  (click)="roll(die.sides, count(die.sides))"
                >Roll {{ count(die.sides) }}{{ die.label }}</button>
                <div class="flex flex-col">
                  <qt-tooltip content="Increase dice count">
                    <button
                      type="button"
                      class="px-1.5 py-0.5 text-xs hover:qt-bg-muted transition-colors disabled:opacity-30 rounded-t border border-b-0"
                      [attr.aria-label]="'Increase ' + die.label + ' count'"
                      [disabled]="rolling() || count(die.sides) >= 100"
                      (click)="adjust(die.sides, 1)"
                    >
                      <qt-icon name="chevron-down" class="w-3 h-3 rotate-180" />
                    </button>
                  </qt-tooltip>
                  <qt-tooltip content="Decrease dice count">
                    <button
                      type="button"
                      class="px-1.5 py-0.5 text-xs hover:qt-bg-muted transition-colors disabled:opacity-30 rounded-b border"
                      [attr.aria-label]="'Decrease ' + die.label + ' count'"
                      [disabled]="rolling() || count(die.sides) <= 1"
                      (click)="adjust(die.sides, -1)"
                    >
                      <qt-icon name="chevron-down" class="w-3 h-3" />
                    </button>
                  </qt-tooltip>
                </div>
              </div>
            }

            @for (option of others; track option.type) {
              <button
                type="button"
                class="w-full px-3 py-2 text-left text-sm hover:qt-bg-muted transition-colors disabled:opacity-50"
                [disabled]="rolling()"
                (click)="roll(option.type, 1)"
              >{{ option.label }}</button>
            }

            <div class="border-t my-1"></div>

            <button
              type="button"
              class="w-full px-3 py-2 text-left text-sm hover:qt-bg-muted transition-colors disabled:opacity-50 flex items-center justify-between"
              [attr.aria-expanded]="customOpen()"
              [disabled]="rolling()"
              (click)="customOpen.set(!customOpen())"
            >
              <span>Custom Roll</span>
              <qt-icon name="chevron-down" class="w-3 h-3 transition-transform" [class.rotate-180]="customOpen()" />
            </button>

            @if (customOpen()) {
              <div class="px-3 py-2 space-y-2 border-t">
                <div class="flex items-center gap-2">
                  <input
                    #rolls
                    type="number"
                    aria-label="Number of rolls"
                    min="1"
                    max="100"
                    class="w-14 qt-input"
                    placeholder="Rolls"
                    [value]="customRolls()"
                    (input)="customRolls.set(rolls.value)"
                  />
                  <span class="text-sm">d</span>
                  <input
                    #sides
                    type="number"
                    aria-label="Sides per die"
                    min="2"
                    max="1000"
                    class="w-16 qt-input"
                    placeholder="Sides"
                    [value]="customSides()"
                    (input)="customSides.set(sides.value)"
                  />
                </div>
                <button
                  type="button"
                  class="w-full px-2 py-1 text-sm qt-button qt-button-primary rounded"
                  [disabled]="rolling()"
                  (click)="rollCustom()"
                >Roll {{ customRolls() }}d{{ customSides() }}</button>
              </div>
            }

            @if (error(); as reason) {
              <div class="px-3 py-2 text-xs qt-text-destructive border-t">{{ reason }}</div>
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class SalonDice {
  readonly disabled = input(false);
  /** A roll was made: the Tools sheet of a narrow chat closes. */
  readonly chosen = input<() => void>(() => {});

  private readonly session = inject(SalonSession);
  private readonly menu = viewChild.required<ElementRef<HTMLElement>>('menu');
  private readonly toggleButton = viewChild.required<ElementRef<HTMLButtonElement>>('toggleButton');

  protected readonly id = `qt-salon-dice-${++nextDiceId}`;
  protected readonly dice = DICE_TYPES;
  protected readonly others = OTHER_OPTIONS;
  protected readonly open = signal(false);
  protected readonly customOpen = signal(false);
  protected readonly customSides = signal('20');
  protected readonly customRolls = signal('1');
  protected readonly rolling = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly counts = signal<Readonly<Record<number, number>>>({});

  constructor() {
    clickOutside({
      element: () => this.menu().nativeElement,
      onClickOutside: () => this.shut(),
      enabled: this.open,
      onEscape: () => () => {
        this.shut();
        this.toggleButton().nativeElement.focus();
      },
      // The Tools sheet of a narrow chat stays open behind it.
      escapeCapture: true,
    });
  }

  protected count(sides: number): number {
    return this.counts()[sides] ?? 1;
  }

  protected adjust(sides: number, by: number): void {
    const count = Math.max(1, Math.min(100, this.count(sides) + by));
    this.counts.update((all) => ({ ...all, [sides]: count }));
  }

  protected toggle(): void {
    this.open.update((open) => !open);
    this.customOpen.set(false);
    this.error.set(null);
  }

  protected rollCustom(): void {
    const sides = parseInt(this.customSides(), 10);
    const rolls = parseInt(this.customRolls(), 10);
    if (isNaN(sides) || sides < 2 || sides > 1000) {
      this.error.set('Sides must be between 2 and 1000');
    } else if (isNaN(rolls) || rolls < 1 || rolls > 100) {
      this.error.set('Rolls must be between 1 and 100');
    } else {
      void this.roll(sides, rolls);
    }
  }

  protected async roll(type: RngRollType, rolls: number): Promise<void> {
    if (this.disabled() || this.rolling()) return;
    this.rolling.set(true);
    this.error.set(null);
    try {
      this.session.composer.addPendingToolResult(await requestRngPendingResult(this.session.chatId(), { type, rolls }));
      this.shut();
      this.chosen()();
    } catch (err) {
      this.error.set(getErrorMessage(err));
    } finally {
      this.rolling.set(false);
    }
  }

  private shut(): void {
    this.open.set(false);
    this.customOpen.set(false);
  }
}
