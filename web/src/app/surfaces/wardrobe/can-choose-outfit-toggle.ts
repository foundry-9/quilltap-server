import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * The "let this character choose their opening outfit" card of the character
 * page's Wardrobe section: the port of `CanChooseOutfitToggle`
 * (`components/wardrobe/CanChooseOutfitToggle.tsx`). It only draws the
 * switch; the page that owns the character keeps the flag.
 */
@Component({
  selector: 'qt-can-choose-outfit-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block border qt-border-default rounded-lg p-4 qt-bg-card' },
  template: `
    <label class="flex items-start gap-3 cursor-pointer">
      <input
        type="checkbox"
        [checked]="checked()"
        (change)="changed.emit($any($event.target).checked)"
        [disabled]="disabled()"
        class="qt-checkbox mt-1"
      />
      <span class="flex-1 min-w-0">
        <span class="qt-text-label block">Let this character choose their opening outfit</span>
        <span class="qt-text-small qt-text-secondary block mt-0.5">
          When enabled, a new chat with this character defaults its Starting Outfit to “Let character choose” instead of their default wardrobe. You can still overrule it per chat.
        </span>
      </span>
    </label>
  `,
})
export class CanChooseOutfitToggle {
  readonly checked = input.required<boolean>();
  readonly disabled = input(false);
  readonly changed = output<boolean>();
}
