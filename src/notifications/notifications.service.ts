import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { NotificationChannel, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { isProduction } from '../common/config.js';

export type NotificationType =
  | 'BOOKING_CONFIRMED'
  | 'CHECKED_IN'
  | 'ESTIMATE_READY'
  | 'ESTIMATE_APPROVED'
  | 'WORK_STARTED'
  | 'SERVICE_COMPLETED'
  | 'READY_FOR_DELIVERY'
  | 'PAYMENT_RECEIVED'
  | 'REFUND_PROCESSED'
  | 'DELIVERED'
  | 'FEEDBACK_REQUEST'
  | 'SERVICE_REMINDER'
  | 'CUSTOM';

export interface NotifyInput {
  customerId: string;
  type: NotificationType;
  message: string;
  subject?: string;
  channel?: NotificationChannel;
  vehicleId?: string | null;
  serviceOrderId?: string | null;
}

type Db = PrismaService | Prisma.TransactionClient;

/** Stored on a notification that could not be delivered because no gateway is connected. */
export const NO_GATEWAY_MESSAGE = 'Not sent: no SMS or e-mail gateway is configured';

/**
 * Delivery gateway. This project has no SMS/e-mail gateway connected, so
 * `configured` is false: messages are recorded as QUEUED with NO_GATEWAY_MESSAGE
 * and nobody is contacted (they are never reported as SENT).
 *
 * To go live, implement `deliver` with a real gateway (an SMS API, SMTP/SES, the
 * WhatsApp Cloud API…) using credentials from the environment, set `configured`
 * to true, then use Resend on the Notifications page for messages still queued.
 */
@Injectable()
export class NotificationProvider {
  readonly configured: boolean = false;

  async deliver(channel: NotificationChannel, recipient: string, subject: string | null, message: string): Promise<void> {
    void recipient;
    void subject;
    void message;
    throw new Error(`No ${channel} gateway is configured`);
  }
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger('Notifications');

  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: NotificationProvider,
  ) {}

  /** Whether messages can actually reach customers (an SMS/e-mail gateway is connected). */
  get canDeliver(): boolean {
    return this.provider.configured;
  }

  /**
   * Records a customer notification. Pass `db` when called inside a transaction:
   * the row is written there and delivered once the transaction has committed
   * (call `dispatch(id)` afterwards) — or immediately when no transaction is given.
   */
  async notify(input: NotifyInput, db?: Prisma.TransactionClient) {
    const client: Db = db ?? this.prisma;
    const customer = await client.customer.findUnique({ where: { id: input.customerId } });
    if (!customer) throw new NotFoundException('Customer not found');
    const channel = input.channel ?? 'SMS';
    const recipient = channel === 'EMAIL' ? customer.email : customer.phone;

    const row = await client.notification.create({
      data: {
        customerId: input.customerId,
        vehicleId: input.vehicleId ?? null,
        serviceOrderId: input.serviceOrderId ?? null,
        channel,
        type: input.type,
        subject: input.subject,
        message: input.message,
        recipient,
        status: 'QUEUED',
      },
    });
    if (!db) return this.dispatch(row.id);
    return row;
  }

  async dispatch(id: string) {
    const n = await this.prisma.notification.findUnique({ where: { id } });
    if (!n) throw new NotFoundException('Notification not found');
    if (!this.provider.configured) {
      // Never log customer contact details or message text in production.
      if (isProduction()) this.logger.warn(`Notification ${n.id} left queued: no SMS/e-mail gateway is configured`);
      else this.logger.log(`[${n.channel}] not sent (no gateway) → ${n.recipient} | ${n.message}`);
      return this.prisma.notification.update({
        where: { id },
        data: { status: 'QUEUED', sentAt: null, error: NO_GATEWAY_MESSAGE },
      });
    }
    try {
      await this.provider.deliver(n.channel, n.recipient, n.subject, n.message);
      return this.prisma.notification.update({
        where: { id },
        data: { status: 'SENT', sentAt: new Date(), error: null },
      });
    } catch (e) {
      return this.prisma.notification.update({
        where: { id },
        data: { status: 'FAILED', error: e instanceof Error ? e.message : 'Delivery failed' },
      });
    }
  }

  /** Delivers every QUEUED notification for an order (use after a transaction commits). */
  async dispatchQueued(where: Prisma.NotificationWhereInput) {
    const queued = await this.prisma.notification.findMany({ where: { ...where, status: 'QUEUED' } });
    for (const n of queued) await this.dispatch(n.id);
  }
}
