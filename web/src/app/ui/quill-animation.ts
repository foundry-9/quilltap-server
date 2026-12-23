import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { Icon } from './icon';

/**
 * The "something is happening" quill: the port of `QuillAnimation`
 * (`components/chat/QuillAnimation.tsx`).
 *
 * Shown while a reply is awaited, while tokens stream in, and while a tool
 * call is still outstanding. Both halves are theme-replaceable and
 * independent: the glyph is the `thinking` icon, which a theme swaps like any
 * other; the motion is `.qt-thinking-indicator` (`_chat.css`), which a theme
 * retunes through `--qt-thinking-*` or replaces outright.
 *
 * @example
 * <qt-quill-animation size="sm" class="ml-2 qt-text-secondary" [label]="null" />
 */
@Component({
  selector: 'qt-quill-animation',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'inline-flex items-center justify-center', '[class]': 'sizeClasses()' },
  template: `<qt-icon name="thinking" [title]="label() ?? undefined" class="qt-thinking-indicator" [class]="sizeClasses()" />`,
})
export class QuillAnimation {
  readonly size = input<'lg' | 'sm'>('lg');
  /**
   * The accessible label; `null` where the indicator sits inside a live region
   * that already says so (the composer's status strip) and would otherwise be
   * announced twice.
   */
  readonly label = input<string | null>('Writing…');

  protected readonly sizeClasses = computed(() => (this.size() === 'lg' ? 'w-12 h-12' : 'w-4 h-4'));
}
