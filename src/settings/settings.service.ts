import { BadRequestException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService, SETTING_DEFAULTS, SettingsReader, type Settings } from '../common/common.services.js';
import type { AuthUser } from '../common/permissions.js';
import { UpdateSettingsDto } from './DTO/settings.dto.js';

const LABELS: Record<keyof Settings, string> = {
  workshopName: 'workshop name',
  tagline: 'tagline',
  address: 'address',
  phone: 'phone',
  email: 'e-mail',
  gstNumber: 'GSTIN',
  currency: 'currency',
  invoiceDueDays: 'invoice due days',
  bookingSlotCapacity: 'booking slot capacity',
  openingTime: 'opening time',
  closingTime: 'closing time',
  reminderIntervalMonths: 'reminder interval (months)',
  reminderIntervalKm: 'reminder interval (km)',
};

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: SettingsReader,
    private readonly activity: ActivityService,
  ) {}

  get() {
    return this.reader.all();
  }

  /** Public, non-sensitive branding for the sign-in screens. */
  async branding() {
    const s = await this.reader.all();
    return { workshopName: s.workshopName, tagline: s.tagline };
  }

  async update(user: AuthUser, dto: UpdateSettingsDto) {
    const current = await this.reader.all();
    const changes = Object.entries(dto).filter(
      ([key, value]) => value !== undefined && key in SETTING_DEFAULTS && current[key as keyof Settings] !== value,
    ) as [keyof Settings, string | number][];

    const next = { ...current, ...Object.fromEntries(changes) } as Settings;
    if (next.openingTime >= next.closingTime) {
      throw new BadRequestException('The closing time must be after the opening time');
    }
    if (changes.length === 0) return current;

    await this.prisma.$transaction(async (tx) => {
      for (const [key, value] of changes) {
        await tx.setting.upsert({
          where: { key },
          create: { key, value: value as Prisma.InputJsonValue },
          update: { value: value as Prisma.InputJsonValue },
        });
      }
      await this.activity.log(
        user,
        'update',
        'Setting',
        null,
        `Updated workshop settings: ${changes.map(([k]) => LABELS[k] ?? k).join(', ')}`,
        tx,
      );
    });
    return this.reader.all();
  }
}
