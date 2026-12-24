import {
  notificationDeliverySchema,
  notificationEventSchema,
  type ClockPort,
  type NotificationDelivery,
  type NotificationEvent,
  type NotificationPort,
} from '../ports/index.js';
import { PortError } from '../ports/index.js';
import { systemClock } from '../state/index.js';
import { settle } from './settle.js';

export interface FakeNotifierOptions {
  readonly enabled?: boolean;
  readonly clock?: ClockPort;
}

/** In-memory notification sink with the same explicit opt-in gate as production adapters. */
export class FakeNotifier implements NotificationPort {
  readonly enabled: boolean;
  readonly sent: NotificationEvent[] = [];
  private readonly clock: ClockPort;

  constructor(options: FakeNotifierOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.clock = options.clock ?? systemClock;
  }

  send(event: NotificationEvent, signal?: AbortSignal): Promise<NotificationDelivery> {
    return settle(() => {
      if (signal?.aborted === true) throw new PortError('aborted', 'notification was cancelled');
      const parsed = notificationEventSchema.safeParse(event);
      if (!parsed.success) throw new PortError('invalid-input', 'notification event is invalid');
      const attemptedAt = this.clock.now().toISOString();
      if (!this.enabled) {
        return notificationDeliverySchema.parse({
          delivered: false,
          attemptedAt,
          reason: 'notifications are disabled',
        });
      }
      this.sent.push(parsed.data);
      return notificationDeliverySchema.parse({ delivered: true, attemptedAt });
    });
  }
}
