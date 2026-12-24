import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import type { IconName } from '@/lib/icons/registry';

export type { IconName };

/**
 * The single, theme-replaceable icon primitive: the port of `Icon`
 * (`components/ui/icon.tsx`).
 *
 * The element is `class="qt-icon" data-icon="<name>"` and nothing else; the
 * glyph and its colour are CSS (`web/src/styles/qt-components/_icons.css`), so a
 * theme overrides an icon by its name. Size and colour come from the classes
 * the caller writes on it (`class="w-5 h-5"`).
 *
 * With no `title` the icon is decorative (`aria-hidden`), which is right
 * whenever visible text or an `aria-label` on the control already names the
 * action. With one it is an image with that name.
 *
 * @example
 * <qt-icon name="settings" class="w-5 h-5" />
 * <qt-icon name="close" class="w-4 h-4" title="Close" />
 */
@Component({
  selector: 'qt-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
  host: {
    class: 'qt-icon',
    '[attr.data-icon]': 'name()',
    '[attr.role]': 'title() ? "img" : null',
    '[attr.aria-hidden]': 'title() ? null : "true"',
    '[attr.aria-label]': 'title() || null',
    '[attr.title]': 'title() || null',
  },
})
export class Icon {
  /** Canonical, theme-overridable icon name. */
  readonly name = input.required<IconName>();
  /** The accessible label; omit for a decorative icon. */
  readonly title = input<string>();
}
