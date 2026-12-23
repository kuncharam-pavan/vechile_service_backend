import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { round2 } from '../common/money.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { CreateFeedbackDto, FeedbackQueryDto, RespondFeedbackDto } from './DTO/feedback.dto.js';

const FEEDBACK_INCLUDE = {
  customer: { select: { id: true, name: true } },
  serviceOrder: {
    select: {
      id: true,
      orderNumber: true,
      vehicle: { select: { registrationNumber: true, brand: true, model: true } },
    },
  },
} satisfies Prisma.FeedbackInclude;

@Injectable()
export class FeedbackService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  private async getOrThrow(id: string) {
    const feedback = await this.prisma.feedback.findUnique({ where: { id }, include: FEEDBACK_INCLUDE });
    if (!feedback) throw new NotFoundException('Feedback not found');
    return feedback;
  }

  async list(q: FeedbackQueryDto) {
    const where: Prisma.FeedbackWhereInput = {
      ...(q.rating !== undefined
        ? { rating: q.rating }
        : q.minRating !== undefined && { rating: { gte: q.minRating } }),
      ...(q.search && {
        OR: [
          { comment: ilike(q.search) },
          { response: ilike(q.search) },
          { customer: { name: ilike(q.search) } },
          { serviceOrder: { orderNumber: ilike(q.search) } },
          { serviceOrder: { vehicle: { registrationNumber: ilike(q.search.replace(/\s/g, '')) } } },
        ],
      }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.feedback.findMany({
        where,
        include: FEEDBACK_INCLUDE,
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.feedback.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async summary() {
    const [agg, groups] = await Promise.all([
      this.prisma.feedback.aggregate({ _avg: { rating: true }, _count: { _all: true } }),
      this.prisma.feedback.groupBy({ by: ['rating'], _count: { _all: true } }),
    ]);
    const distribution: Record<1 | 2 | 3 | 4 | 5, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const g of groups) {
      if (g.rating >= 1 && g.rating <= 5) distribution[g.rating as 1 | 2 | 3 | 4 | 5] = g._count._all;
    }
    return {
      average: round2(agg._avg.rating ?? 0),
      count: agg._count._all,
      distribution,
    };
  }

  async get(id: string) {
    return this.getOrThrow(id);
  }

  async create(actor: AuthUser, dto: CreateFeedbackDto) {
    const order = await this.prisma.serviceOrder.findUnique({
      where: { id: dto.serviceOrderId },
      include: {
        vehicle: { select: { customerId: true, registrationNumber: true } },
        feedback: { select: { id: true } },
      },
    });
    if (!order) throw new NotFoundException('Service order not found');
    if (order.status !== 'DELIVERED') {
      throw new BadRequestException('Feedback can only be recorded after the vehicle has been delivered');
    }
    if (order.feedback) throw new ConflictException('Feedback has already been recorded for this job');

    try {
      const feedback = await this.prisma.feedback.create({
        data: {
          serviceOrderId: order.id,
          customerId: order.vehicle.customerId,
          rating: dto.rating,
          comment: dto.comment,
        },
        include: FEEDBACK_INCLUDE,
      });
      await this.activity.log(
        actor,
        'create',
        'Feedback',
        feedback.id,
        `Recorded ${dto.rating}★ feedback for ${order.orderNumber} (${order.vehicle.registrationNumber})`,
      );
      return feedback;
    } catch (e) {
      // A concurrent request recorded feedback for the same job first.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Feedback has already been recorded for this job');
      }
      throw e;
    }
  }

  async respond(actor: AuthUser, id: string, dto: RespondFeedbackDto) {
    const existing = await this.getOrThrow(id);
    const feedback = await this.prisma.feedback.update({
      where: { id },
      data: { response: dto.response, respondedAt: new Date() },
      include: FEEDBACK_INCLUDE,
    });
    await this.activity.log(actor, 'respond', 'Feedback', id, `Responded to feedback from ${existing.customer.name}`);
    return feedback;
  }

  async remove(actor: AuthUser, id: string) {
    const existing = await this.getOrThrow(id);
    await this.prisma.feedback.delete({ where: { id } });
    await this.activity.log(actor, 'delete', 'Feedback', id, `Deleted feedback from ${existing.customer.name}`);
    return { id };
  }
}
