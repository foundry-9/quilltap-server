import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from '../../data/realtime.service';
import { readHeldRolls } from '../../data/salon-staff';
import { SalonSession } from '../salon/salon-session';
import { HeldRollDialog } from './held-roll-dialog';

/**
 * The rolls Pascal holds for the operator's word, one at a time and the
 * oldest first: the port of `CustomToolInterventionDialog`. A hold is the
 * server's and not the stream's, so a reload, or a second window, finds it
 * waiting still.
 */
@Component({
  selector: 'qt-held-rolls',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HeldRollDialog],
  host: { class: 'contents' },
  template: `
    <!-- By its id: each roll begins with nothing changed. -->
    @for (hold of first(); track hold.id) {
      <qt-held-roll-dialog [hold]="hold" [waiting]="holds().length - 1" [settled]="readAgain" />
    }
  `,
})
export class HeldRolls {
  private readonly session = inject(SalonSession);
  private readonly realtime = inject(RealtimeService);
  private readonly queryClient = inject(QueryClient);
  private readonly key = computed(() => queryKeys.customTools.interventions(this.session.chatId()));

  private readonly query = injectQuery(() => ({
    queryKey: this.key(),
    queryFn: ({ signal }: { signal: AbortSignal }) => readHeldRolls(this.session.chatId(), signal),
    enabled: !!this.session.chatId(),
    refetchInterval: this.realtime.refetchInterval(5_000),
  }));
  protected readonly holds = computed(() => this.query.data()?.holds ?? []);
  protected readonly first = computed(() => this.holds().slice(0, 1));
  protected readonly readAgain = (): Promise<void> => this.queryClient.invalidateQueries({ queryKey: this.key() });
}
