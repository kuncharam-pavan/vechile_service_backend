import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import { dateRange } from '../service-orders/date-range.js';
import { ActivityQueryDto } from './DTO/activity.dto.js';

const ACTIVITY_INCLUDE = {
  user: { select: { id: true, name: true, role: true } },
} satisfies Prisma.ActivityLogInclude;

/** Read side of the audit trail written by ActivityService. */
@Injectable()
export class ActivityQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: ActivityQueryDto) {
    const where: Prisma.ActivityLogWhereInput = {
      entity: q.entity,
      action: q.action,
      userId: q.userId,
      createdAt: dateRange(q.from, q.to),
      ...(q.search && {
        OR: [{ summary: ilike(q.search) }, { user: { name: ilike(q.search) } }, { entityId: q.search }],
      }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.activityLog.findMany({
        where,
        include: ACTIVITY_INCLUDE,
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.activityLog.count({ where }),
    ]);
    return paged(data, total, q);
  }

  /** Distinct entity names present in the log, for the filter menu. */
  async entities() {
    const rows = await this.prisma.activityLog.findMany({
      distinct: ['entity'],
      select: { entity: true },
      orderBy: { entity: 'asc' },
    });
    return rows.map((r) => r.entity);
  }
}
