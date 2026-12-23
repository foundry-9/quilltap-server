import { Injectable } from '@angular/core';

import { ItemDialog } from '../item-browser/item-dialog';

/**
 * The Create Project dialog, which any surface opens with
 * `inject(NewProjectDialog).open()`: Prospero's own list, its empty state and
 * Home's New Project button. It asks for a name and a description, makes the
 * project, says how it went, and closes itself once the project is made; every
 * project list then reads again. It covers the pane it was opened from.
 *
 * React's two callers each mount `CreateProjectDialog`
 * (`components/projects/CreateProjectDialog.tsx`) and wire it to
 * `useCreateProject`; here the dialog does that itself. It mounts itself on
 * the window the first time it is opened, so a caller draws nothing.
 */
@Injectable({ providedIn: 'root' })
export class NewProjectDialog extends ItemDialog<never> {
  protected readonly load = () => import('./create-project-dialog').then((m) => m.CreateProjectDialog);
}
