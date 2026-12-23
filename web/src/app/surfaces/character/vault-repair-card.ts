import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import type { CharacterVaultHealth } from '@/lib/characters/vault/health.types';
import { getErrorMessage } from '@/lib/error-utils';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { ToastService } from '../../ui/toast.service';
import { characterRequest } from './character-request';

const REPAIR_FAILURE = 'The vault could not be repaired.';

/**
 * What the character page shows instead of a dead page when the character's
 * vault is broken (the item GET answers 503): the port of `VaultRepairCard`
 * (`app/aurora/[id]/components/VaultRepairCard.tsx`).
 *
 * It reads `?action=vault-health`, which answers from the row and the file
 * list, and lists each layout file: present or absent, and the parser's
 * complaint about one that will not parse. The repair seeds only what is
 * absent (`?action=repair-vault`). A file that is present but broken is never
 * rewritten: what it holds lives nowhere else, and mending it is the
 * operator's, in the Scriptorium.
 */
@Component({
  selector: 'qt-vault-repair-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="flex min-h-screen items-center justify-center p-4">
      <section class="qt-card w-full max-w-xl space-y-4 p-6" aria-labelledby="vault-repair-heading">
        <h1 id="vault-repair-heading" class="qt-card-title">This character’s vault is in disarray</h1>
        <p class="qt-text-secondary">
          The papers that make up this character could not be read as a whole, so the page cannot open. Below is the inventory of what the vault holds. Nothing here has been altered on your behalf.
        </p>

        @if (query.isLoading()) {
          <p class="qt-text-small">Taking stock of the vault…</p>
        }

        @if (health(); as report) {
          @if (!report.linked) {
            <p class="qt-text-small">This character has no vault at all. Repair will furnish a fresh, empty one.</p>
          }
          <ul class="space-y-1" aria-label="Vault files">
            @for (file of report.files; track file.path) {
              <li class="qt-text-small">
                <code class="qt-code-inline">{{ file.path }}</code> — {{ statusOf(file) }}@if (file.error) {<span class="qt-text-destructive"> ({{ file.error }})</span>}
              </li>
            }
          </ul>

          @if (report.needsAttention.length > 0) {
            <p class="qt-text-small">
              {{ report.needsAttention.join(', ') }} {{ report.needsAttention.length === 1 ? 'is' : 'are' }} present but will not parse. Repair leaves such files strictly alone — they hold this character’s only copy of what they say. Mend {{ report.needsAttention.length === 1 ? 'it' : 'them' }} by hand in the Scriptorium, then return here.
            </p>
          }

          <div class="flex flex-wrap gap-2">
            @if (report.repairable.length > 0 || !report.linked) {
              <button type="button" class="qt-button qt-button-primary" [disabled]="repairing()" (click)="repair()">
                {{ repairing() ? 'Repairing…' : 'Restore ' + (report.repairable.join(' and ') || 'the vault') }}
              </button>
            }
            <button type="button" class="qt-button qt-button-secondary" (click)="lookAgain()">Look again</button>
            <button type="button" class="qt-button qt-button-secondary" (click)="back.emit()">Back to Characters</button>
          </div>
        }
      </section>
    </div>
  `,
})
export class VaultRepairCard {
  readonly characterId = input.required<string>();
  readonly back = output<void>();

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  protected readonly repairing = signal(false);
  protected readonly query = injectQuery(() => {
    const id = this.characterId();
    return {
      queryKey: queryKeys.characters.vaultHealth(id),
      queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
        apiFetch<{ health: CharacterVaultHealth }>(`/api/v1/characters/${id}?action=vault-health`, { signal: abort, cache: 'no-store' }),
    };
  });
  protected readonly health = computed(() => this.query.data()?.health ?? null);

  protected statusOf(file: CharacterVaultHealth['files'][number]): string {
    if (!file.present) return file.keystone ? 'missing' : 'absent';
    return file.parses === false ? 'unreadable' : 'in order';
  }

  /**
   * After a repair here, or by hand in the Scriptorium: take the inventory
   * again and read the character, so the page opens itself once the vault
   * reads.
   */
  protected async lookAgain(): Promise<void> {
    await this.query.refetch();
    await this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(this.characterId()) });
  }

  protected async repair(): Promise<void> {
    this.repairing.set(true);
    try {
      const { seeded = [] } = await characterRequest<{ seeded?: string[] }>(
        `/api/v1/characters/${this.characterId()}?action=repair-vault`,
        { method: 'POST' },
        REPAIR_FAILURE,
      );
      this.toasts.success(
        seeded.length > 0
          ? `Restored ${seeded.join(' and ')} to their factory settings.`
          : 'Nothing was missing; nothing was written.',
      );
      await this.lookAgain();
    } catch (error) {
      this.toasts.error(getErrorMessage(error, REPAIR_FAILURE));
    } finally {
      this.repairing.set(false);
    }
  }
}
