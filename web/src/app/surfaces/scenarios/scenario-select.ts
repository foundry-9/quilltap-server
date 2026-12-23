import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  booleanAttribute,
  computed,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

import {
  groupScenariosByGroup,
  sortCharacterScenarios,
  sortStoreScenarios,
} from '@/lib/ui/scenario/scenario-options';
import {
  BROWSE_SCENARIO_VALUE,
  CUSTOM_SCENARIO_VALUE,
  GENERAL_SCENARIO_PREFIX,
  GROUP_SCENARIO_PREFIX,
  PROJECT_SCENARIO_PREFIX,
  scenarioOptionLabel,
  scenarioSelectionToValue,
  scenarioValueToSelection,
  type CharacterScenario,
  type GeneralScenarioOption,
  type GroupScenarioOption,
  type ProjectScenarioOption,
  type ScenarioSelection,
} from '@/lib/ui/scenario/scenario-selection';

/** One optgroup as it is drawn. */
interface Tier {
  label: string;
  options: Array<{ value: string; label: string }>;
}

/**
 * The scenario dropdown: the port of `ScenarioSelect`
 * (`components/scenario/ScenarioSelect.tsx`), shared by the New Chat dialog
 * and the Salon sidebar. The four tiers are optgroups beneath a standing
 * "Custom..." entry; a pick from outside the chat's own hierarchy shows in an
 * "Elsewhere" optgroup that holds just that pick.
 *
 * It is given its options and its selection and reports a new one
 * (`changed`); what is done with free text is the surface's own business.
 * With `browsable` it also offers "Browse all scenarios…", which is an action
 * (`browseAsked`) and never a selection.
 *
 * Archived entries come here only when the surface asked the server for them;
 * they are marked "(archived)" and can still be chosen.
 *
 * @example
 * <qt-scenario-select selectId="new-chat-scenario-select" [selection]="selection()" [generalScenarios]="general()"
 *   browsable (changed)="select($event)" (browseAsked)="browsing.set(true)" />
 */
@Component({
  selector: 'qt-scenario-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <select
      #select
      [attr.id]="selectId() ?? null"
      [class]="selectClass()"
      [disabled]="disabled()"
      [attr.aria-label]="label() ?? null"
      (change)="choose(select.value)"
    >
      <option [value]="custom">Custom...</option>
      @if (browsable()) {
        <option [value]="browse">Browse all scenarios…</option>
      }
      @for (tier of tiers(); track tier.label) {
        <optgroup [label]="tier.label">
          @for (option of tier.options; track option.value) {
            <option [value]="option.value">{{ option.label }}</option>
          }
        </optgroup>
      }
    </select>
  `,
})
export class ScenarioSelect {
  readonly selection = input.required<ScenarioSelection>();
  readonly projectScenarios = input<readonly ProjectScenarioOption[]>([]);
  readonly generalScenarios = input<readonly GeneralScenarioOption[]>([]);
  readonly groupScenarios = input<readonly GroupScenarioOption[]>([]);
  /**
   * Character scenarios, offered only when a single LLM character is in play:
   * with two there is no unambiguous "the character".
   */
  readonly characterScenarios = input<readonly CharacterScenario[] | null>(null);
  /** Marks the character scenario the character itself calls default. */
  readonly characterDefaultScenarioId = input<string | null>(null);
  /** Offer "Browse all scenarios…". */
  readonly browsable = input(false, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  /** The select's own id, for a `<label for>`. */
  readonly selectId = input<string>();
  readonly selectClass = input('qt-select mb-2');
  /** The select's accessible name, where no label names it. */
  readonly label = input<string>();

  readonly changed = output<ScenarioSelection>();
  readonly browseAsked = output<void>();

  protected readonly custom = CUSTOM_SCENARIO_VALUE;
  protected readonly browse = BROWSE_SCENARIO_VALUE;
  private readonly element = viewChild.required<ElementRef<HTMLSelectElement>>('select');
  /** Counts the choices, so each is followed by a render that shows the selection held. */
  private readonly choices = signal(0);

  protected readonly tiers = computed<Tier[]>(() => {
    const selection = this.selection();
    const defaultId = this.characterDefaultScenarioId();
    const tiers: Tier[] = [
      {
        label: 'Project Scenarios',
        options: sortStoreScenarios(this.projectScenarios()).map((s) => ({
          value: `${PROJECT_SCENARIO_PREFIX}${s.path}`,
          label: scenarioOptionLabel(s, ' (project default)'),
        })),
      },
      {
        label: 'General Scenarios',
        options: sortStoreScenarios(this.generalScenarios()).map((s) => ({
          value: `${GENERAL_SCENARIO_PREFIX}${s.path}`,
          label: scenarioOptionLabel(s, ' (general default)'),
        })),
      },
      ...groupScenariosByGroup(this.groupScenarios()).map(({ groupId, groupName, scenarios }) => ({
        label: `Group Scenarios: ${groupName}`,
        options: scenarios.map((s) => ({
          value: `${GROUP_SCENARIO_PREFIX}${groupId}:${s.path}`,
          label: scenarioOptionLabel(s, ' (group default)'),
        })),
      })),
      {
        label: 'Character Scenarios',
        options: sortCharacterScenarios(this.characterScenarios() ?? []).map((s) => ({
          value: s.id,
          label: scenarioOptionLabel(
            { name: s.title, isDefault: defaultId === s.id, archived: s.archived, description: s.description },
            ' (character default)',
          ),
        })),
      },
    ].filter((tier) => tier.options.length > 0);
    if (selection.kind === 'store') {
      tiers.unshift({ label: 'Elsewhere', options: [{ value: scenarioSelectionToValue(selection), label: selection.label }] });
    }
    return tiers;
  });

  constructor() {
    // The select shows the selection it is given, whatever was last clicked:
    // after "Browse…", after a choice the surface did not take, and once the
    // options that hold the selection arrive. A selection no option holds
    // shows the first entry, as it does in React.
    afterRenderEffect(() => {
      this.choices();
      this.tiers();
      const select = this.element().nativeElement;
      select.value = scenarioSelectionToValue(this.selection());
      if (select.selectedIndex < 0) select.selectedIndex = 0;
    });
  }

  protected choose(value: string): void {
    this.choices.update((n) => n + 1);
    if (value === BROWSE_SCENARIO_VALUE) this.browseAsked.emit();
    else this.changed.emit(scenarioValueToSelection(value, this.selection()));
  }
}
