import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from './permissions.js';

type Db = PrismaService | Prisma.TransactionClient;

/** Human-readable, gap-tolerant document numbers: JC-2026-00042. */
@Injectable()
export class NumberingService {
  constructor(private readonly prisma: PrismaService) {}

  async next(prefix: string, db: Db = this.prisma): Promise<string> {
    const year = new Date().getFullYear();
    const key = `${prefix}-${year}`;
    const counter = await db.counter.upsert({
      where: { key },
      create: { key, value: 1 },
      update: { value: { increment: 1 } },
    });
    return `${prefix}-${year}-${String(counter.value).padStart(5, '0')}`;
  }
}

/** Audit trail shown as "Recent activity" on the dashboard. */
@Injectable()
export class ActivityService {
  constructor(private readonly prisma: PrismaService) {}

  async log(
    user: AuthUser | null | undefined,
    action: string,
    entity: string,
    entityId: string | null,
    summary: string,
    db: Db = this.prisma,
  ) {
    await db.activityLog.create({
      data: { action, entity, entityId, summary, userId: user?.userId ?? null },
    });
  }
}

export const SETTING_DEFAULTS = {
  workshopName: 'Apex Auto Care',
  tagline: 'Precision service for every drive',
  address: '42 Ring Road, Banjara Hills, Hyderabad 500034',
  phone: '+91 40 4000 1234',
  email: 'service@apexautocare.in',
  gstNumber: '36ABCDE1234F1Z5',
  currency: 'INR',
  invoiceDueDays: 7,
  bookingSlotCapacity: 6,
  openingTime: '09:00',
  closingTime: '19:00',
  reminderIntervalMonths: 6,
  reminderIntervalKm: 10000,
} as const;

export type Settings = { -readonly [K in keyof typeof SETTING_DEFAULTS]: (typeof SETTING_DEFAULTS)[K] extends number ? number : string };

@Injectable()
export class SettingsReader {
  constructor(private readonly prisma: PrismaService) {}

  async all(): Promise<Settings> {
    const rows = await this.prisma.setting.findMany();
    const out = { ...SETTING_DEFAULTS } as Record<string, unknown>;
    for (const r of rows) if (r.key in out) out[r.key] = r.value;
    return out as Settings;
  }
}
