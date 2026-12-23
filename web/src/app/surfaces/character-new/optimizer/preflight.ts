import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';

import { OPTIMIZER_INSTRUCTIONS_MAX_LENGTH } from '@/lib/characters/optimizer-limits';
import type { OptimizerConnectionProfile } from '@/lib/ui/character/optimizer';

import { Icon } from '../../../ui/icon';

/** What the operator settles before a run. */
export interface OptimizerChoices {
  /** Picked by hand; empty until then. */
  profileId: string;
  instructions: string;
  useMemories: boolean;
  maxMemories: number;
  searchQuery: string;
  useSemanticSearch: boolean;
  sinceDate: string;
  beforeDate: string;
  saveToVault: boolean;
}

export const FIRST_CHOICES: OptimizerChoices = {
  profileId: '',
  instructions: '',
  useMemories: true,
  maxMemories: 30,
  searchQuery: '',
  useSemanticSearch: true,
  sinceDate: '',
  beforeDate: '',
  saveToVault: false,
};

let nextFormId = 0;

/**
 * What a refinement run works from: the model, the operator's instructions,
 * the memories and how they are chosen, and where the proposals go. The
 * preflight part of `CharacterOptimizerModal`
 * (`components/characters/optimizer/CharacterOptimizerModal.tsx`).
 */
@Component({
  selector: 'qt-optimizer-preflight',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'flex flex-col gap-5' },
  template: `
    <div class="qt-card p-4">
      <p class="qt-body text-sm leading-relaxed">
        This instrument shall propose refinements to every corner of the character&rsquo;s profile &mdash; fields, scenarios, system prompts, appearance, wardrobe and aliases &mdash; upon whichever grounds you furnish: the patterns of behaviour recorded in their Commonplace Book, your own written instructions, or both together. You shall review each proposal and accept, reject, or amend it as your editorial judgement sees fit.
      </p>
    </div>

    @if (profiles().length === 0) {
      <div class="qt-card p-4 qt-border-destructive/30 qt-bg-destructive/5">
        <div class="flex items-center gap-2 qt-text-destructive mb-2">
          <qt-icon name="alert-triangle" class="w-4 h-4" />
          <span class="text-sm font-semibold">No Connection Profile Available</span>
        </div>
        <p class="qt-body-sm qt-text-secondary">
          The refinement proceedings require an AI connection profile to be configured. Please visit The Foundry&rsquo;s Connection Profiles section to establish one before proceeding.
        </p>
      </div>
    } @else {
      <div class="flex flex-col gap-2">
        <label class="qt-label" [attr.for]="id + '-profile'">Select AI Model</label>
        <select #profile [id]="id + '-profile'" class="qt-select" (change)="set({ profileId: profile.value })">
          @for (one of profiles(); track one.id) {
            <option [value]="one.id" [selected]="one.id === profileId()">{{ one.name }}</option>
          }
        </select>
        <p class="qt-helper">The selected model shall perform the analysis and compose the proposed refinements.</p>
      </div>

      <div class="flex flex-col gap-2">
        <label class="qt-label" [attr.for]="id + '-instructions'">Your Instructions <span class="qt-text-secondary font-normal">(optional)</span></label>
        <textarea
          #instructions
          class="qt-textarea min-h-[7rem]"
          rows="5"
          placeholder="e.g. &ldquo;She has left the navy and now runs a bookshop in Bath; rewrite everything to suit, and soften her temper considerably.&rdquo;"
          [id]="id + '-instructions'"
          [attr.maxlength]="most"
          [attr.aria-describedby]="id + '-instructions-help'"
          [value]="choices().instructions"
          (input)="set({ instructions: instructions.value })"
        ></textarea>
        <div class="flex justify-between gap-3">
          <p [id]="id + '-instructions-help'" class="qt-helper">
            Direction the automata shall apply across every core file it touches. Where your instructions and the memoirs disagree, your instructions carry the day.
          </p>
          <span class="qt-helper flex-shrink-0 tabular-nums">{{ choices().instructions.length }}/{{ most }}</span>
        </div>
      </div>

      <label class="flex items-start gap-3 cursor-pointer">
        <input #memories type="checkbox" class="qt-checkbox mt-0.5" [checked]="choices().useMemories" (change)="set({ useMemories: memories.checked })" />
        <span class="flex flex-col gap-1">
          <span class="qt-label text-sm">Consult the Commonplace Book</span>
          <span class="qt-helper">
            Draw upon the character&rsquo;s most-reinforced memories as well. Untick to refine from your instructions alone.
          </span>
        </span>
      </label>

      @if (!choices().useMemories && !choices().instructions.trim()) {
        <p class="qt-helper qt-text-warning" role="status">With the Commonplace Book closed, the automata require instructions to proceed.</p>
      }

      @if (choices().useMemories) {
        <div class="flex flex-col gap-2">
          <label class="qt-label" [attr.for]="id + '-most'">Maximum Memories to Analyse: <span class="qt-text-brand font-semibold">{{ choices().maxMemories }}</span></label>
          <input
            #mostMemories
            type="range"
            min="5"
            max="200"
            step="5"
            class="qt-range w-full"
            [id]="id + '-most'"
            [value]="choices().maxMemories"
            (input)="set({ maxMemories: mostMemories.valueAsNumber })"
          />
          <div class="flex justify-between text-[10px] qt-text-secondary">
            <span>5</span>
            <span>200</span>
          </div>
        </div>

        <details class="qt-card">
          <summary class="px-4 py-3 cursor-pointer qt-label select-none">Filter Memories</summary>
          <div class="px-4 pb-4 flex flex-col gap-4 border-t qt-border-default pt-3">
            <div class="flex flex-col gap-2">
              <label class="qt-label" [attr.for]="id + '-query'">Search Query</label>
              <input
                #query
                type="text"
                class="qt-input"
                placeholder="e.g. &ldquo;betrayal&rdquo; or &ldquo;relationship with the duke&rdquo;"
                maxlength="500"
                [id]="id + '-query'"
                [value]="choices().searchQuery"
                (input)="set({ searchQuery: query.value })"
              />
              <label class="flex items-center gap-2 text-sm qt-text-secondary">
                <input #semantic type="checkbox" class="qt-checkbox" [checked]="choices().useSemanticSearch" (change)="set({ useSemanticSearch: semantic.checked })" />
                Use semantic search (finds conceptually related memories)
              </label>
            </div>

            <div class="flex gap-4">
              <div class="flex flex-col gap-1 flex-1">
                <label class="qt-label" [attr.for]="id + '-since'">Since</label>
                <input #since type="date" class="qt-input" [id]="id + '-since'" [value]="choices().sinceDate" (input)="set({ sinceDate: since.value })" />
              </div>
              <div class="flex flex-col gap-1 flex-1">
                <label class="qt-label" [attr.for]="id + '-before'">Before</label>
                <input #before type="date" class="qt-input" [id]="id + '-before'" [value]="choices().beforeDate" (input)="set({ beforeDate: before.value })" />
              </div>
            </div>
          </div>
        </details>
      }

      @if (vaultAvailable()) {
        <div class="qt-card p-4 flex flex-col gap-2">
          <label class="flex items-start gap-3 cursor-pointer">
            <input #vault type="checkbox" class="qt-checkbox mt-0.5" [checked]="choices().saveToVault" (change)="set({ saveToVault: vault.checked })" />
            <span class="flex flex-col gap-1">
              <span class="qt-label text-sm">Save as suggestions in the vault (for later discussion)</span>
              <span class="qt-helper">
                In lieu of applying amendments directly, the proceedings shall be inscribed as a markdown dossier in the character&rsquo;s vault &mdash; at
                <code class="qt-code-inline text-[11px] mx-1">Suggestions/refinement-&lt;timestamp&gt;.md</code>
                &mdash; so that author and character may review and debate the proposals at leisure before any are commissioned.
              </span>
            </span>
          </label>
        </div>
      }
    }
  `,
})
export class OptimizerPreflight {
  readonly choices = model.required<OptimizerChoices>();
  readonly profiles = input.required<readonly OptimizerConnectionProfile[]>();
  /** The model in force: the one picked, else the character's own or the default. */
  readonly profileId = input.required<string>();
  /** The character has a vault the proposals can be filed in. */
  readonly vaultAvailable = input(false);

  protected readonly id = `qt-optimizer-${++nextFormId}`;
  protected readonly most = OPTIMIZER_INSTRUCTIONS_MAX_LENGTH;

  protected set(change: Partial<OptimizerChoices>): void {
    this.choices.update((choices) => ({ ...choices, ...change }));
  }
}
