import { ChangeDetectionStrategy, Component } from '@angular/core';

import { CALLIOPE_AVATAR } from '@/lib/ui/theme-editor/calliope-client';

/**
 * Calliope's picture, for her panel, her messages and the editor's button.
 * Its size is the caller's class. The port of `CalliopeAvatar`
 * (`components/theme-editor/calliope/CalliopeAvatar.tsx`). A module of its
 * own, so the button never loads her transcript.
 */
@Component({
  selector: 'qt-calliope-avatar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'qt-avatar' },
  template: `<img [src]="CALLIOPE_AVATAR" alt="" class="qt-avatar-image" />`,
})
export class CalliopeAvatar {
  protected readonly CALLIOPE_AVATAR = CALLIOPE_AVATAR;
}
