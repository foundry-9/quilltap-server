import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from '@angular/core';

import { ARCHETYPES, DEFAULT_ARCHETYPE_ID, createUserProfile } from '@/lib/ui/first-run/user-profile';

import { FirstRunStep } from '../first-run-step';
import { PageNavigator } from '../page-navigator';

/**
 * Step 2 of first run, **Set Up Your Profile**: the port of
 * `app/setup/profile/page.tsx`. A name and an archetype make the operator's
 * own character (`createUserProfile`, shared with React and Quick Setup);
 * the page then loads `/setup/providers` afresh, so the next step starts
 * with the character just created rather than a stale cache.
 */
@Component({
  selector: 'qt-profile-setup-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FirstRunStep],
  template: `
    <div class="qt-auth-page flex items-center justify-center min-h-screen p-4">
      <div class="qt-card max-w-lg w-full p-6 space-y-6">
        <div>
          <qt-first-run-step [step]="2" />
          <h1 class="qt-heading-2">Set Up Your Profile</h1>
          <p class="qt-text-muted mt-1">
            Tell us a bit about yourself so your characters know who they're talking to.
          </p>
        </div>

        <p class="qt-alert qt-alert-info text-sm">
          Train to catch?
          <a href="/setup/quick" class="underline font-medium">Take the Express Route</a>: a name, a key and a model on
          a single page, and the house sees to the rest.
        </p>

        <div>
          <label for="profile-name" class="qt-text-label block mb-1">What should we call you?</label>
          <input
            #nameField
            id="profile-name"
            type="text"
            class="qt-input w-full p-2"
            placeholder="Enter your name"
            [value]="name()"
            [disabled]="loading()"
            (input)="name.set(nameField.value)"
            (keydown.enter)="submit()"
          />
        </div>

        <div>
          <p id="setup-role-heading" class="qt-text-label block mb-2">How would you describe your role?</p>
          <div class="space-y-2" role="group" aria-labelledby="setup-role-heading">
            @for (archetype of archetypes; track archetype.id) {
              <button
                type="button"
                class="w-full p-4 text-left rounded-lg transition-all"
                [class]="selectedArchetype() === archetype.id ? 'qt-option-selected' : 'qt-option-unselected'"
                [attr.aria-pressed]="selectedArchetype() === archetype.id"
                [disabled]="loading()"
                (click)="selectedArchetype.set(archetype.id)"
              >
                <div class="font-medium">{{ archetype.label }}</div>
                <p class="qt-text-muted qt-text-small mt-1">{{ archetype.description }}</p>
              </button>
            }
          </div>
        </div>

        @if (error()) {
          <p role="alert" class="qt-alert qt-alert-error text-sm">{{ error() }}</p>
        }

        <button
          type="button"
          class="qt-button qt-button-primary w-full py-2"
          [disabled]="loading() || !name().trim()"
          (click)="submit()"
        >
          {{ loading() ? 'Setting up...' : 'Continue' }}
        </button>

        <p class="qt-text-xs qt-text-muted text-center">
          You can change your name, avatar, and details anytime from Aurora.
        </p>
      </div>
    </div>
  `,
})
export class ProfileSetupPage {
  private readonly navigator = inject(PageNavigator);
  private readonly nameField = viewChild<ElementRef<HTMLInputElement>>('nameField');

  protected readonly archetypes = ARCHETYPES;
  protected readonly name = signal('');
  protected readonly selectedArchetype = signal<string>(DEFAULT_ARCHETYPE_ID);
  protected readonly loading = signal(false);
  protected readonly error = signal('');

  constructor() {
    // React's `autoFocus`.
    afterNextRender(() => this.nameField()?.nativeElement.focus());
  }

  protected async submit(): Promise<void> {
    const name = this.name().trim();
    if (!name) {
      this.error.set('Please enter a name.');
      return;
    }

    const archetype = ARCHETYPES.find((a) => a.id === this.selectedArchetype());
    if (!archetype) {
      this.error.set('Please select an archetype.');
      return;
    }

    this.error.set('');
    this.loading.set(true);

    try {
      await createUserProfile(name, archetype);
      // A full page load: a fresh session must see the characters just created.
      this.navigator.go('/setup/providers');
    } catch (err) {
      this.error.set(err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.');
    } finally {
      this.loading.set(false);
    }
  }
}
