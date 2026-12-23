import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { PROFILE_KIND_INFO, type ProfileKind } from '@/lib/profiles/kinds';

import { injectInvalidateProfileLists } from '../../../data/profiles';
import { ProfileEditor, type ProfileEditorRequest, type ProfileRowOfKind } from './profile-editor';

/**
 * The one door to the profile editors: the port of `ProfileEditorHost` and
 * `useProfileEditor` (`components/profiles/ProfileEditorHost.tsx`).
 *
 * A view mounts one and calls it: `openNew(kind, { provider? })` for a new
 * connection, image or embedding profile, its provider chosen when a
 * provider's card asked; `openEdit(kind, profile)` for a stored one. It holds
 * the editor that is open, if any, and after a save refreshes the kind's list
 * and the keys everywhere they are shown. Each opening mounts a fresh editor
 * (#294).
 *
 * The Providers card mounts one for its By provider view (`ProviderEditorsPart`),
 * and each By kind list its own.
 *
 * @example
 * <button type="button" (click)="editor.openNew('image')">New Profile</button>
 * <qt-profile-editor-host #editor />
 */
@Component({
  selector: 'qt-profile-editor-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProfileEditor],
  host: { class: 'contents' },
  template: `
    @for (opening of openings(); track opening.seq) {
      <qt-profile-editor [request]="opening.request" (saved)="refresh(opening.request.kind)" (closed)="openings.set([])" />
    }
  `,
})
export class ProfileEditorHost {
  /** The editor that is open, or none: a list, so a new opening is a new editor. */
  protected readonly openings = signal<readonly { request: ProfileEditorRequest; seq: number }[]>([]);
  private readonly invalidate = injectInvalidateProfileLists();
  private seq = 0;

  /** Open a new profile of `kind`, with `provider` chosen when given. */
  openNew(kind: ProfileKind, options: { provider?: string } = {}): void {
    this.open({ kind, profile: null, provider: options.provider });
  }

  /** Open a stored profile of `kind` for editing. */
  openEdit<K extends ProfileKind>(kind: K, profile: ProfileRowOfKind[K]): void {
    this.open({ kind, profile } as ProfileEditorRequest);
  }

  protected refresh(kind: ProfileKind): void {
    void this.invalidate(PROFILE_KIND_INFO[kind].queryKeysNamespace, 'apiKeys');
  }

  private open(request: ProfileEditorRequest): void {
    this.openings.set([{ request, seq: ++this.seq }]);
  }
}
