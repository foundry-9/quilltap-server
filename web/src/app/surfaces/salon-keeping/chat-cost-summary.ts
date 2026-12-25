import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { formatCostForDisplay, formatTokenCount } from '@/lib/utils/format-tokens';

import { Icon } from '../../ui/icon';
import { SalonSession } from '../salon/salon-session';

interface ChatCost {
  totalTokens: number;
  estimatedCostUSD: number | null;
  priceSource: string;
}

/**
 * The chat's tokens and what they are thought to have cost, in the toolbar,
 * while Settings asks for chat totals: `ChatCostSummary`'s compact form, the
 * only one anything draws. The view reads it again as the transcript grows.
 */
@Component({
  selector: 'qt-chat-cost-summary',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    @if (cost(); as total) {
      <div class="flex items-center gap-2 text-xs qt-text-secondary">
        <span class="hidden md:inline">{{ tokens() }} tokens</span>
        <span class="md:hidden">{{ tokens() }}</span>
        @if (total.estimatedCostUSD !== null) {
          <span class="qt-text-secondary/50">•</span>
          <span>{{ money(total.estimatedCostUSD) }}</span>
          @if (total.priceSource === 'openrouter-estimate') {
            <span class="qt-text-warning cursor-help" title="Cost estimated using OpenRouter pricing data. Actual cost may vary.">
              <qt-icon name="info" class="w-3.5 h-3.5" />
            </span>
          }
          @if (total.priceSource === 'unavailable') {
            <span class="qt-text-secondary/50" title="Pricing data unavailable">*</span>
          }
        }
      </div>
    }
  `,
})
export class ChatCostSummary {
  private readonly session = inject(SalonSession);
  private readonly shown = computed(() => this.session.settings()?.tokenDisplaySettings?.showChatTotals ?? false);

  private readonly query = injectQuery(() => {
    const chatId = this.session.chatId();
    return {
      queryKey: queryKeys.chats.cost(chatId),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        try {
          return await apiFetch<ChatCost>(`/api/v1/chats/${chatId}?action=cost`, { signal });
        } catch (error) {
          // A missing total is a smaller thing than a red line in the console.
          if (!signal.aborted) console.warn(`ChatCostSummary: ${getErrorMessage(error)} (chatId=${chatId})`);
          throw error;
        }
      },
      enabled: chatId !== '' && this.shown(),
      retry: false,
    };
  });
  protected readonly cost = computed(() => {
    const data = this.shown() ? this.query.data() : undefined;
    return data && data.totalTokens !== 0 ? data : null;
  });
  protected readonly tokens = computed(() => formatTokenCount(this.cost()?.totalTokens ?? 0));
  protected readonly money = formatCostForDisplay;
}
