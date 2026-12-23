import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { TokenDef } from '@/lib/themes/engine/client';
import {
  detachToLiteral,
  followPrimitive,
  joinDarkToLight,
  keywordOptions,
  resetToken,
  rowContrast,
  separateDarkValue,
  setTokenValue,
  tokenRowDomId,
  tokenRowView,
  type EditorMode,
  type RowModeView,
  type RowSource,
} from '@/lib/themes/editor-model';
import { contrastHandOffText } from '@/lib/ui/theme-inspect/hand-off';

import { jsonEqual } from '../../data/draft';
import { Icon } from '../../ui/icon';
import { CALLIOPE_HAND_OFF } from './calliope/hand-off';
import type { ControlProps } from './controls/control';
import { ValueControl } from './controls/value-control';
import { mintId, valueOf } from './dom';
import { DraftEditing } from './editing';
import { SelectValue } from './select-value';

/** Where a value comes from, in words. */
function sourceText(source: RowSource): string {
  switch (source.kind) {
    case 'theme':
      return 'Set by this theme';
    case 'choice':
      return `Set by the ${source.choiceLabel.toLowerCase()} choice (${source.option})`;
    case 'unset':
      return 'Left unset: each place keeps its own manner';
    default:
      return 'The house default';
  }
}

/** One contrast pair a colour is half of: whether it passes, by how much, and "Ask Calliope" when it does not. */
@Component({
  selector: 'qt-contrast-line',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: {
    class: 'block qt-text-xs',
    '[class.qt-text-muted]': "finding().status === 'unchecked'",
    '[class.qt-text-secondary]': "finding().status === 'pass'",
    '[class.qt-text-destructive]': "finding().status === 'fail'",
  },
  template: `
    @let found = finding();
    @if (found.status === 'unchecked') {
      <span class="font-medium">Unchecked</span> {{ relation() }} ({{ found.pair.kind }}): {{ found.reason }}
    } @else {
      <qt-icon [name]="found.status === 'pass' ? 'check' : 'alert-triangle'" class="qt-icon-inline-note" />
      <span class="font-medium">{{ found.status === 'pass' ? 'Passes' : 'Falls short' }}</span> {{ found.ratio?.toFixed(2) }}:1 {{ relation() }}, needs {{ found.threshold }}:1 ({{ found.pair.kind }})
      @if (found.status === 'fail' && handOff) {
        <button type="button" class="qt-inline-link qt-text-xs" (click)="ask()">Ask Calliope</button>
      }
    }
  `,
})
export class ContrastLine {
  readonly line = input.required<ReturnType<typeof rowContrast>[number]>();

  protected readonly handOff = inject(CALLIOPE_HAND_OFF);
  protected readonly finding = computed(() => this.line().finding);
  protected readonly relation = computed(() => (this.line().role === 'foreground' ? `on ${this.line().against}` : `under ${this.line().against}`));

  protected ask(): void {
    this.handOff?.ask(contrastHandOffText(this.finding()));
  }
}

const OWN_VALUE = '';

/**
 * One mode's value: what it follows, the control, and the type check of what
 * is in force. What the heading's row offers is the content. The port of
 * `ModeBlock` (`components/theme-editor/TokenRow.tsx`).
 */
@Component({
  selector: 'qt-token-mode-block',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, SelectValue, ValueControl],
  host: { class: 'block space-y-1 min-w-0' },
  template: `
    <div class="flex items-center justify-between gap-2 flex-wrap">
      <p class="qt-text-label-xs">{{ heading() }}</p>
      <ng-content />
    </div>
    @if (offerFollow()) {
      <div class="flex items-center gap-2">
        <label [attr.for]="followId" class="qt-text-xs qt-text-secondary flex-shrink-0">Follows</label>
        <select [id]="followId" class="qt-select qt-text-xs min-w-0 flex-1" [qtSelectValue]="selected()" (change)="follow(valueOf($event))">
          <option [value]="OWN_VALUE">Nothing: a value of its own</option>
          @if (followsToken(); as followed) {
            <option [value]="'token:' + followed.name">{{ followed.label }} (as the house has it)</option>
          }
          @for (primitive of primitives(); track primitive) {
            <option [value]="primitive">Primitive “{{ primitive }}”</option>
          }
          @if (missingPrimitive(); as missing) {
            <option [value]="missing">Primitive “{{ missing }}” (missing)</option>
          }
        </select>
      </div>
    }
    <qt-value-control [props]="control()" (committed)="commit($event)" />
    @if (problem()) {
      <p role="status" class="qt-text-xs qt-text-destructive">
        <qt-icon name="alert-triangle" class="qt-icon-inline-note" />
        The value in force does not fit: {{ problem() }}.
      </p>
    }
  `,
})
export class TokenModeBlock {
  readonly token = input.required<TokenDef>();
  readonly mode = input.required<EditorMode>();
  readonly view = input.required<RowModeView>();
  readonly primitives = input.required<readonly string[]>();
  readonly problem = input.required<string | null>();
  /** The heading over the block ("Light", "Dark", or "Light and dark"). */
  readonly heading = input.required<string>();
  readonly familyInForce = input.required<string | null>();

  private readonly editing = inject(DraftEditing);
  protected readonly OWN_VALUE = OWN_VALUE;
  protected readonly followId = mintId('follow');
  protected readonly valueOf = valueOf;

  private readonly followedPrimitive = computed(() => this.view().follows?.primitive ?? null);
  protected readonly followsToken = computed(() => (this.followedPrimitive() ? null : (this.view().follows ?? null)));
  protected readonly offerFollow = computed(() => this.primitives().length > 0 || this.followedPrimitive() !== null);
  protected readonly selected = computed(() => {
    const token = this.followsToken();
    return this.followedPrimitive() ?? (token ? `token:${token.name}` : OWN_VALUE);
  });
  protected readonly missingPrimitive = computed(() => {
    const followed = this.followedPrimitive();
    return followed && !this.primitives().includes(followed) ? followed : null;
  });
  protected readonly control = computed<ControlProps>(() => {
    const token = this.token();
    const view = this.view();
    return {
      type: token.type,
      label: `${token.label}, ${this.mode()}`,
      options: keywordOptions(token),
      value: view.value,
      literal: view.literal,
      placeholder: view.source.kind === 'unset' ? token.default : undefined,
      familyInForce: this.familyInForce(),
    };
  });

  protected follow(choice: string): void {
    const { name } = this.token();
    const mode = this.mode();
    if (choice === this.selected() || choice.startsWith('token:')) return;
    if (choice === OWN_VALUE) this.editing.edit(this.key(), (s) => detachToLiteral(s.tokens, s.resolved, name, mode));
    else this.editing.edit(this.key(), (s) => followPrimitive(s.tokens, name, mode, choice));
  }

  protected commit(value: string): void {
    const { name } = this.token();
    const mode = this.mode();
    this.editing.edit(this.key(), (s) => setTokenValue(s.tokens, name, mode, value));
  }

  private key(): string {
    return `${this.token().name}:${this.mode()}`;
  }
}

/**
 * One token's row, for any type. The port of `TokenRow`
 * (`components/theme-editor/TokenRow.tsx`).
 *
 * What every row shares lives here: the label, name and help, where the value
 * comes from (the default, a choice, this theme, or unset), what it follows
 * and the means to point it at a primitive or give it a value of its own,
 * reset, the dark value apart from light, the type check of the value in
 * force, and, for colours, the swatch and the contrast of each pair. The
 * value itself is edited by the control for the token's type.
 *
 * The row computes its view from the editing snapshot, so an edit elsewhere
 * draws it again only when its own view changes.
 */
@Component({
  selector: 'qt-token-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ContrastLine, Icon, TokenModeBlock],
  host: { class: 'contents' },
  template: `
    @let row = view();
    @let def = token();
    <div [id]="domId()" tabindex="-1" class="py-3 scroll-mt-24" role="group" [attr.aria-labelledby]="labelId">
      <div class="flex items-start gap-3">
        @if (def.type === 'color') {
          <span
            role="img"
            [attr.aria-label]="def.label + ' in ' + row.mode + ': ' + (row.shown.literal || 'does not come down to one colour')"
            class="inline-block w-6 h-6 rounded border qt-border-default flex-shrink-0"
            [style.background]="row.shown.literal || null"
          ></span>
        }
        <div class="min-w-0 flex-1 space-y-2">
          <div class="flex items-start justify-between gap-2 flex-wrap">
            <div class="min-w-0">
              <p [id]="labelId" class="font-medium qt-text">{{ def.label }}</p>
              <p class="qt-text-xs qt-text-muted font-mono">{{ def.name }}</p>
              @if (def.description) {
                <p class="qt-text-xs qt-text-secondary mt-1">{{ def.description }}</p>
              }
              <p class="qt-text-xs qt-text-secondary mt-1">{{ sourceText(row.shown.source) }}@if (row.shown.follows; as followed) {<ng-container> · follows </ng-container><em>{{ followed.label }}</em>}@if (row.shown.literal && row.shown.literal !== row.shown.value) {<span class="font-mono"> ({{ row.shown.literal }})</span>}</p>
            </div>
            <button
              type="button"
              class="qt-button qt-button-ghost qt-button-sm"
              [disabled]="!row.overridden"
              [attr.aria-label]="'Reset ' + def.label + ' to the house default'"
              (click)="reset()"
            >
              <qt-icon name="refresh" class="w-4 h-4" />
              <span class="ml-1">Reset</span>
            </button>
          </div>

          <div class="grid gap-3 @xl:grid-cols-2">
            <qt-token-mode-block
              mode="light"
              [token]="def"
              [view]="row.light"
              [primitives]="row.primitives"
              [problem]="row.problems.light"
              [heading]="row.sameAsLight ? 'Light and dark' : 'Light'"
              [familyInForce]="row.familyInForce"
            >
              @if (row.sameAsLight) {
                <button type="button" class="qt-button qt-button-ghost qt-button-sm" [attr.aria-label]="'Give ' + def.label + ' a dark value of its own'" (click)="darkApart()">
                  <qt-icon name="moon" class="w-4 h-4" />
                  <span class="ml-1">Dark apart</span>
                </button>
              }
            </qt-token-mode-block>
            @if (!row.sameAsLight) {
              <qt-token-mode-block
                mode="dark"
                heading="Dark"
                [token]="def"
                [view]="row.dark"
                [primitives]="row.primitives"
                [problem]="row.problems.dark"
                [familyInForce]="row.familyInForce"
              >
                <button type="button" class="qt-button qt-button-ghost qt-button-sm" [attr.aria-label]="'Make ' + def.label + ' the same in dark as in light'" (click)="sameAsLight()">
                  <qt-icon name="sun" class="w-4 h-4" />
                  <span class="ml-1">Same as light</span>
                </button>
              </qt-token-mode-block>
            }
          </div>

          @if (row.contrast.length > 0) {
            <ul class="space-y-0.5" [attr.aria-label]="'Contrast of ' + def.label + ' in ' + row.mode">
              @for (line of row.contrast; track line.finding.pair.id) {
                <li><qt-contrast-line [line]="line" /></li>
              }
            </ul>
          }
        </div>
      </div>
    </div>
  `,
})
export class TokenRow {
  readonly token = input.required<TokenDef>();

  private readonly editing = inject(DraftEditing);
  protected readonly labelId = mintId('token');
  protected readonly sourceText = sourceText;
  protected readonly domId = computed(() => tokenRowDomId(this.token().name));
  protected readonly view = computed(() => tokenRowView(this.token(), this.editing.snapshot()), { equal: jsonEqual });

  protected reset(): void {
    const { name } = this.token();
    this.editing.edit(`${name}:reset`, (s) => resetToken(s.tokens, name));
  }

  protected darkApart(): void {
    const { name } = this.token();
    this.editing.edit(`${name}:dark`, (s) => separateDarkValue(s.tokens, s.resolved, name));
  }

  protected sameAsLight(): void {
    const { name } = this.token();
    this.editing.edit(`${name}:dark`, (s) => joinDarkToLight(s.tokens, s.resolved, name));
  }
}
