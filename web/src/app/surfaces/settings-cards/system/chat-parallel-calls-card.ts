import { ChangeDetectionStrategy, Component } from '@angular/core';

import { queryKeys } from '@/lib/query/keys';
import { ChatParallelCallsSettingsSchema } from '@/lib/schemas/settings.types';

import { InstanceNumberSetting } from '../shared/instance-number-setting';

/** The GET's `backgroundRoute`: the background model a chat on the default profile uses. */
interface BackgroundRoute {
  isLocal: boolean;
  provider: string;
  modelName: string;
  profileName: string | null;
}

/**
 * The Parallel Calls card: how many calls a chat makes at once where none reads
 * another's answer. More than one to a background model on this machine is
 * warned of, never refused (#435): a server with several slots can take them. The
 * port of `ChatParallelCallsSettings`.
 */
@Component({
  selector: 'qt-chat-parallel-calls-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InstanceNumberSetting],
  host: { class: 'block' },
  template: `
    <qt-instance-number-setting #dial
      field="maxParallelCalls"
      label="Run at most"
      unit="calls at a time"
      inputId="chat-parallel-calls"
      loadingText="Loading parallel-call settings&hellip;"
      loadFailure="Failed to load parallel-call settings"
      saveFailure="Failed to save parallel-call settings"
      saved="Parallel calls saved"
      [url]="url"
      [queryKey]="key"
      [fallback]="fallback"
      [min]="min"
      [max]="max"
    >
      <ng-container intro>
        In the course of a conversation the house runs a number of small errands that have no need to wait upon one another: the several things a character looks up in a single breath, the notes taken for each person&rsquo;s memory once a turn has closed, and the tidying that follows a fresh summary. This dial sets how many such errands may be abroad at once. The characters themselves still speak strictly in turn; nothing here hurries one of them past another.
      </ng-container>
      <ng-container footnote>
        <strong>A word of caution:</strong> a model running on your own machine (Ollama, LM Studio and their kin) generally attends to one request at a time, so extra calls merely wait in its queue, or slow one another down; for such a model, set this to 1. A hosted provider with strict rate limits may also refuse a crowd; if memories begin to go missing to rate-limit errors, turn this down. This is a separate dial from Character Generation, which paces the long batches Aurora sends when building a character.
      </ng-container>
      <div warning class="contents">
        @if (localModel(dial.data()); as route) {
          @if (dial.entered() > 1) {
            <div class="qt-alert-warning" role="status">
              <p class="qt-text-small">
                <strong>Mind the queue:</strong> your background model, {{ nameOf(route) }}, runs on your own machine. If its server answers one request at a time, {{ dial.entered() }} calls sent together will wait in its queue and may run out of time. Set this to 1 unless you have given that server several slots.
              </p>
            </div>
          }
        }
      </div>
    </qt-instance-number-setting>
  `,
})
export class ChatParallelCallsCard {
  protected readonly url = '/api/v1/settings/chat-parallel-calls';
  protected readonly key = queryKeys.settings.chatParallelCalls;
  protected readonly fallback = ChatParallelCallsSettingsSchema.parse({}).maxParallelCalls;
  /** The server's bounds. */
  private readonly bounds = ChatParallelCallsSettingsSchema.shape.maxParallelCalls.unwrap();
  protected readonly min = this.bounds.minValue ?? 1;
  protected readonly max = this.bounds.maxValue ?? undefined;

  /** The background route the GET names, when it is a model on this machine. */
  protected localModel(data: Record<string, unknown> | undefined): BackgroundRoute | null {
    const route = data?.['backgroundRoute'] as BackgroundRoute | null | undefined;
    return route && typeof route === 'object' && route.isLocal === true ? route : null;
  }

  protected nameOf(route: BackgroundRoute): string {
    return route.profileName ? `“${route.profileName}” (${route.modelName})` : route.modelName;
  }
}
