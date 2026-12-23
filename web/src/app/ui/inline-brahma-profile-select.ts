import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { injectConnectionProfiles } from '../data/profiles';
import { takenChoice } from './taken-choice';

/** A connection profile, as far as the picker reads one. */
interface ProfileRow {
  id: string;
  name: string;
  provider: string;
  modelName?: string;
  isDefault?: boolean;
  allowToolUse?: boolean;
}

/**
 * A select of the connection profiles an agent that works through its tools
 * may run on: Brahma's inline answerer, in Settings and on a project's page,
 * and Calliope. The empty choice means "inherit"; the caller says what is
 * inherited. A profile with tool use switched off is not offered, and a saved
 * choice that has gone, or lost its tools since, is still shown and called
 * what it is, since the server passes over it. The port of
 * `InlineBrahmaProfileSelect` (`components/brahma-console/`).
 *
 * The caller names it: a `<label for>` with `selectId`, or `labelledBy`.
 *
 * @example
 * <label for="engine">Engine</label>
 * <qt-inline-brahma-profile-select
 *   selectId="engine"
 *   inheritLabel="Use my default profile"
 *   [value]="profileId()"
 *   (chosen)="save($event)"
 * />
 */
@Component({
  selector: 'qt-inline-brahma-profile-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <!-- Named by the caller's label over selectId, or by labelledBy. -->
    <select
      #select
      [class]="selectClass()"
      [id]="selectId()"
      [attr.aria-labelledby]="labelledBy() ?? null"
      [disabled]="disabled() || profiles.isLoading()"
      (change)="chosen.emit(takenChoice(select, selected()) || null)"
    >
      <option value="" [selected]="selected() === ''">{{ inheritLabel() }}</option>
      @if (missing()) {
        <option [value]="selected()" selected>(a profile that has since left the building)</option>
      }
      @if (passedOver(); as profile) {
        <option [value]="profile.id" selected>{{ profile.name }} — tool use switched off, so passed over</option>
      }
      @for (profile of offered(); track profile.id) {
        <option [value]="profile.id" [selected]="profile.id === selected()">{{ labelOf(profile) }}</option>
      }
    </select>
  `,
})
export class InlineBrahmaProfileSelect {
  readonly selectId = input('');
  /** The id of the element that names the select, when no label does. */
  readonly labelledBy = input<string>();
  readonly value = input<string | null | undefined>(null);
  /** What the empty choice is called. */
  readonly inheritLabel = input.required<string>();
  readonly disabled = input(false);
  readonly selectClass = input('qt-select w-full max-w-md');
  /** The profile chosen, or null for the inherited one. */
  readonly chosen = output<string | null>();

  protected readonly takenChoice = takenChoice;
  protected readonly profiles = injectConnectionProfiles<ProfileRow>({ staleTime: Infinity });
  protected readonly selected = computed(() => this.value() ?? '');
  private readonly chosenProfile = computed(() => this.profiles.data()?.find((one) => one.id === this.selected()));
  protected readonly missing = computed(
    () => !this.profiles.isLoading() && this.selected() !== '' && !this.chosenProfile(),
  );
  protected readonly passedOver = computed(() => {
    const profile = this.chosenProfile();
    return profile?.allowToolUse === false ? profile : null;
  });
  protected readonly offered = computed(() => (this.profiles.data() ?? []).filter((one) => one.allowToolUse !== false));

  protected labelOf(profile: ProfileRow): string {
    const model = profile.modelName ? ` • ${profile.modelName}` : '';
    return `${profile.name} (${profile.provider}${model})${profile.isDefault ? ' — your default' : ''}`;
  }
}
