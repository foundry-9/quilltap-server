import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, contentChild, input, output, signal, type TemplateRef } from '@angular/core';

import { groupsOf, type ConditionJoiner } from '@/lib/pascal/tool-draft';
import { judgeLineSlotEdit } from '@/lib/ui/custom-tools/conditions';

interface Joined {
  id: string;
  joiner?: ConditionJoiner;
}

/**
 * A chip list drawn as its lines: the chips of a line must all hold, an OR
 * starts the next, and a switch before every chip but the first splits or
 * folds them. The chip is the caller's `<ng-template #chip let-condition>`.
 * The port of `ConditionGroups`.
 */
@Component({
  selector: 'qt-condition-groups',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  host: { class: 'block' },
  template: `
    @for (group of groups(); track group[0].id; let line = $index) {
      <div [class]="line > 0 ? 'border-t qt-border-default pt-1 mt-1' : ''">
        <div class="flex items-center gap-2 flex-wrap">
          @for (condition of group; track condition.id; let place = $index) {
            @if (line > 0 || place > 0) {
              @let either = line > 0 && place === 0;
              <button
                type="button"
                class="qt-button qt-button-ghost qt-button-sm font-mono text-xs"
                [attr.aria-label]="either ? 'Joined by OR — switch to AND' : 'Joined by AND — switch to OR'"
                [attr.title]="
                  either
                    ? 'OR starts a new line: any line that holds will do. Click to fold it into the line above.'
                    : 'AND keeps this test on the same line: every test on a line must hold. Click to start a new line.'
                "
                (click)="joined.emit({ id: condition.id, joiner: either ? 'and' : 'or' })"
              >{{ either ? 'OR' : 'AND' }}</button>
            }
            <ng-container [ngTemplateOutlet]="chip()" [ngTemplateOutletContext]="{ $implicit: condition }" />
          }
        </div>
      </div>
    }
  `,
})
export class ConditionGroups {
  readonly conditions = input.required<readonly Joined[]>();
  readonly joined = output<{ id: string; joiner: ConditionJoiner }>();

  protected readonly chip = contentChild.required<TemplateRef<unknown>>('chip');
  protected readonly groups = computed(() => groupsOf(this.conditions()));
}

/** Changes a chip as it now stands. */
export type ChipEdit<C> = (chip: C) => C;

/**
 * A chip list and the rule that a line tests each thing once: a choice that
 * would repeat a test of its line is refused, and `notice` says why. A key is
 * let through as it is typed. The port of `useLineSlotGuard`.
 */
export class ChipList<C extends Joined> {
  readonly notice = signal<string | null>(null);

  constructor(
    private readonly rule: {
      read: () => readonly C[];
      write: (next: C[]) => void;
      sameSlot: (a: C, b: C) => boolean;
      describe: (next: C) => string;
      isKeyEdit: (previous: C, next: C) => boolean;
    },
  ) {}

  edit(id: string, edit: ChipEdit<C>): void {
    const conditions = this.rule.read();
    const chip = conditions.find((one) => one.id === id);
    if (!chip) return;
    const next = edit(chip);
    const { collides, refused } = judgeLineSlotEdit(conditions, next, this.rule.sameSlot, this.rule.isKeyEdit);
    this.notice.set(collides ? this.rule.describe(next) : null);
    if (!refused) this.rule.write(conditions.map((one) => (one.id === id ? next : one)));
  }

  add(chip: C): void {
    this.notice.set(null);
    this.rule.write([...this.rule.read(), chip]);
  }

  remove(id: string): void {
    this.notice.set(null);
    this.rule.write(this.rule.read().filter((one) => one.id !== id));
  }

  join({ id, joiner }: { id: string; joiner: ConditionJoiner }): void {
    this.notice.set(null);
    this.rule.write(this.rule.read().map((one) => (one.id === id ? { ...one, joiner } : one)));
  }
}
