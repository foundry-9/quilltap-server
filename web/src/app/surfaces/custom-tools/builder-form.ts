import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import {
  IDENTIFIER_PATTERN,
  MAX_CHIP_LABEL_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_TITLE_LENGTH,
  displayTitle,
} from '@/lib/pascal/custom-tool.types';
import { slugFromTitle } from '@/lib/pascal/tool-draft';
import { coerceIdentifier } from '@/lib/ui/custom-tools/builder';

import { takenChoice } from '../../ui/taken-choice';
import { GateSection } from './gate-section';
import { ToolFieldIntervention } from './intervention-toggle';
import { IssueLines } from './issue-lines';
import { OracleSection } from './oracle-section';
import { ParametersSection } from './parameters-section';
import { putBack } from './put-back';
import { RollSection } from './roll-section';
import { TriggerPhrasesField } from './trigger-phrases-field';
import { WorkbenchDraft } from './workbench-draft';

const CHIP_LABEL_HINT =
  'Optional. Names each RUN on the chip and the announcement heading, rendered after the deal — ' +
  'takes {{value}}, {{roll}}, {{dice}}, {{params.name}}, {{metadata.key}}, {{state.path}}, and {{llm}}. ' +
  'Blank, and the title labels the chip.';

/**
 * Everything in the form's column but the side effects and the outcome table:
 * what the tool is, who may reach for it, its parameters, its roll and its
 * oracle. The port of `BuilderForm`.
 */
@Component({
  selector: 'qt-builder-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GateSection, IssueLines, OracleSection, ParametersSection, RollSection, ToolFieldIntervention, TriggerPhrasesField],
  host: { class: 'block space-y-4' },
  template: `
    <section class="qt-card p-4 space-y-3">
      <h2 class="qt-card-title text-sm">The contrivance itself</h2>

      <div>
        <div class="flex items-center gap-2">
          <label for="wb-title" class="qt-label">Title</label>
          <qt-tool-field-intervention field="title" label="Show the title in the hold dialog" />
        </div>
        <input
          #title
          id="wb-title"
          type="text"
          class="qt-input w-full"
          [value]="draft().title"
          [attr.maxlength]="limits.title"
          [placeholder]="cased() || 'Force the Lock'"
          (input)="retitle(title.value)"
        />
        <p class="qt-hint">Optional. Leave it blank and the table announces {{ cased() ? '“' + cased() + '”' : 'a title-cased name' }}.</p>
      </div>

      <div>
        <div class="flex items-center gap-2">
          <label for="wb-chip-label" class="qt-label">Chip label</label>
          <qt-tool-field-intervention field="chipLabel" label="Show the chip label in the hold dialog" />
        </div>
        <input
          #chipLabel
          id="wb-chip-label"
          type="text"
          class="qt-input w-full"
          [class.qt-input-error]="chipLabelError()"
          [value]="draft().chipLabel"
          [attr.maxlength]="limits.chipLabel"
          [placeholder]="chipLabelExample"
          (input)="bench.patch({ chipLabel: chipLabel.value })"
        />
        <p [class]="chipLabelError() ? 'text-xs qt-text-destructive mt-1' : 'qt-hint'">{{ chipLabelError() ?? chipLabelHint }}</p>
        <qt-issue-lines [warnings]="chipLabelWarnings()" />
      </div>

      <div>
        <label for="wb-name" class="qt-label">Name</label>
        <input
          #name
          id="wb-name"
          type="text"
          class="qt-input w-full font-mono"
          [class.qt-input-error]="nameError()"
          [value]="draft().name"
          [attr.pattern]="namePattern"
          placeholder="force_the_lock"
          (input)="rename(name)"
        />
        <p [class]="nameError() ? 'text-xs qt-text-destructive mt-1' : 'qt-hint'">{{ nameError() ?? 'The tool’s identity: lowercase, starts with a letter, 1–64 characters.' }}</p>
      </div>

      <div>
        <label for="wb-description" class="qt-label">Description</label>
        <textarea
          #description
          id="wb-description"
          rows="2"
          class="qt-textarea w-full"
          [class.qt-input-error]="descriptionError()"
          [value]="draft().description"
          [attr.maxlength]="limits.description"
          (input)="bench.patch({ description: description.value })"
        ></textarea>
        <p class="qt-hint flex justify-between">
          <span>What the tool does <em>in the fiction</em> — this is how a model decides to reach for it.</span>
          <span>{{ draft().description.length }}/{{ limits.description }}</span>
        </p>
      </div>

      <div class="flex flex-wrap gap-4 text-sm">
        <label class="flex items-center gap-2" title="Tombstone: suppresses this name at this tier and every farther one">
          <input #off type="checkbox" class="qt-checkbox" [checked]="draft().disabled" (change)="bench.patch({ disabled: off.checked })" />
          Disabled (tombstone)
        </label>
        <label class="flex items-center gap-2" title="Off: the house does not show the odds — models see only name, description, and parameters">
          <input #odds type="checkbox" class="qt-checkbox" [checked]="draft().revealOdds" (change)="bench.patch({ revealOdds: odds.checked })" />
          Reveal the odds
        </label>
        <span class="flex items-center gap-2">
          <label class="flex items-center gap-2">
            Results
            <select #seen class="qt-select qt-select-sm" aria-label="Default visibility" (change)="setVisibility(seen)">
              <option value="public" [selected]="draft().defaultVisibility === 'public'">announced publicly</option>
              <option value="whisper" [selected]="draft().defaultVisibility === 'whisper'">whispered</option>
            </select>
          </label>
          <qt-tool-field-intervention field="visibility" label="Show the visibility in the hold dialog" />
        </span>
        <span class="flex items-center gap-2">
          <label
            class="flex items-center gap-2"
            title="On: the character who rolled announces the outcome under their own name and face. A roll nobody in particular made is still Pascal's to announce."
          >
            <input #announce type="checkbox" class="qt-checkbox" [checked]="draft().announceAsCharacter" (change)="bench.patch({ announceAsCharacter: announce.checked })" />
            The character announces it
          </label>
          <qt-tool-field-intervention field="announcer" label="Show the announcer in the hold dialog" />
        </span>
        <label
          class="flex items-center gap-2"
          title="On: each run a character or a trigger phrase reaches waits for you before Pascal announces it. The model is never told. A character who can read this store can read the flag."
        >
          <input #hold type="checkbox" class="qt-checkbox" [checked]="draft().intervention.enabled" (change)="holdRolls(hold.checked)" />
          Let me take a hand in each roll
        </label>
      </div>
      @if (draft().intervention.enabled) {
        <p class="qt-hint">
          With this on, each run a character or a trigger phrase reaches is held at the table until you have looked it over; only then does Pascal announce it. The model is never told. Mind that a character who can read this store can read the flag.
        </p>
      }

      <qt-trigger-phrases-field />
    </section>

    <qt-gate-section />
    <qt-parameters-section />
    <qt-roll-section />
    <qt-oracle-section />
  `,
})
export class BuilderForm {
  protected readonly bench = inject(WorkbenchDraft);
  protected readonly draft = this.bench.draft;

  protected readonly limits = { title: MAX_TITLE_LENGTH, chipLabel: MAX_CHIP_LABEL_LENGTH, description: MAX_DESCRIPTION_LENGTH };
  protected readonly namePattern = IDENTIFIER_PATTERN.source;
  protected readonly chipLabelExample = 'Agent lambda — {{params.label}}';
  protected readonly chipLabelHint = CHIP_LABEL_HINT;

  /** While true, a typed title makes the name too (§4.1): for a tool that has no name yet. */
  private nameFollowsTitle = this.draft().name === '';
  /** The name as the table would announce it, if there is one. */
  protected readonly cased = computed(() => (this.draft().name ? displayTitle({ name: this.draft().name }) : ''));

  protected readonly nameError = computed(() => this.bench.fault((w) => w.section === 'identity' && w.field === 'name'));
  protected readonly chipLabelError = computed(() => this.bench.fault((w) => w.section === 'identity' && w.field === 'chipLabel'));
  protected readonly chipLabelWarnings = computed(() =>
    this.bench.messages('warning', (w) => w.section === 'identity' && w.field === 'chipLabel'),
  );
  protected readonly descriptionError = computed(() => this.bench.fault((w) => w.section === 'identity' && w.field === 'description'));

  protected retitle(title: string): void {
    this.bench.patch(this.nameFollowsTitle ? { title, name: slugFromTitle(title) } : { title });
  }

  protected rename(field: HTMLInputElement): void {
    this.nameFollowsTitle = false;
    const name = coerceIdentifier(field.value);
    putBack(field, name);
    this.bench.patch({ name });
  }

  protected setVisibility(select: HTMLSelectElement): void {
    this.bench.patch({ defaultVisibility: takenChoice(select, this.draft().defaultVisibility) as 'public' | 'whisper' });
  }

  protected holdRolls(enabled: boolean): void {
    this.bench.change((draft) => ({ ...draft, intervention: { ...draft.intervention, enabled } }));
  }
}
