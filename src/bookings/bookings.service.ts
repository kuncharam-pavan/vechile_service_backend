import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { BookingStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService, NumberingService, SettingsReader, type Settings } from '../common/common.services.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ServiceOrdersService } from '../service-orders/service-orders.service.js';
import { dateRange } from '../service-orders/date-range.js';
import { formatDateTime, vehicleLabel } from '../service-orders/format.js';
import { lockBooking, lockVehicle } from '../service-orders/order-lock.js';
import {
  canChangeBookingStatus,
  isInPast,
  isWithinOpeningHours,
  OPEN_BOOKING_STATUSES,
  SLOT_FREE_STATUSES,
  slotKey,
  slotWindow,
} from './booking-rules.js';
import { BookingQueryDto, BookingStatusDto, CheckInDto, CreateBookingDto, UpdateBookingDto } from './DTO/booking.dto.js';

const BOOKING_INCLUDE = {
  customer: { select: { id: true, name: true, phone: true, email: true } },
  vehicle: {
    select: { id: true, registrationNumber: true, brand: true, model: true, type: true, currentMileage: true },
  },
  servicePackage: { select: { id: true, code: true, name: true, labourCharge: true, estimatedMinutes: true } },
  serviceOrder: { select: { id: true, orderNumber: true, status: true } },
} satisfies Prisma.BookingInclude;

type BookingWithRelations = Prisma.BookingGetPayload<{ include: typeof BOOKING_INCLUDE }>;

/** Namespace for pg_advisory_xact_lock(namespace, slot) so slot locks never collide with other locks. */
const SLOT_LOCK_NAMESPACE = 41_001;

const BOOKING_LABELS: Record<BookingStatus, string> = {
  PENDING: 'pending',
  CONFIRMED: 'confirmed',
  CHECKED_IN: 'checked-in',
  CANCELLED: 'cancelled',
  NO_SHOW: 'no-show',
};

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
    private readonly numbering: NumberingService,
    private readonly settings: SettingsReader,
    private readonly notifications: NotificationsService,
    private readonly orders: ServiceOrdersService,
  ) {}

  async list(q: BookingQueryDto) {
    const where: Prisma.BookingWhereInput = {
      status: q.status,
      customerId: q.customerId,
      vehicleId: q.vehicleId,
      scheduledAt: q.date ? dateRange(q.date, q.date) : dateRange(q.from, q.to),
    };
    if (q.search) {
      const reg = q.search.replace(/[\s-]/g, '');
      where.OR = [
        { bookingNumber: ilike(q.search) },
        { complaint: ilike(q.search) },
        { customer: { name: ilike(q.search) } },
        { customer: { phone: { contains: q.search } } },
        ...(reg ? [{ vehicle: { registrationNumber: ilike(reg) } }] : []),
      ];
    }
    // A day/range view reads naturally earliest-first; the full list newest-first.
    const defaultOrder = q.date || q.from ? 'asc' : 'desc';
    const [data, total] = await this.prisma.$transaction([
      this.prisma.booking.findMany({
        where,
        include: BOOKING_INCLUDE,
        orderBy: { scheduledAt: q.sortOrder ?? defaultOrder },
        ...pageArgs(q),
      }),
      this.prisma.booking.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async getOne(id: string) {
    const booking = await this.prisma.booking.findUnique({ where: { id }, include: BOOKING_INCLUDE });
    if (!booking) throw new NotFoundException('Booking not found');
    return booking;
  }

  async create(user: AuthUser, dto: CreateBookingDto) {
    const when = new Date(dto.scheduledAt);
    if (isInPast(when)) throw new BadRequestException('The booking time cannot be in the past');
    const settings = await this.settings.all();
    this.assertOpeningHours(when, settings);

    const [customer, vehicle] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: dto.customerId } }),
      this.prisma.vehicle.findUnique({ where: { id: dto.vehicleId } }),
    ]);
    if (!customer) throw new NotFoundException('Customer not found');
    if (!vehicle) throw new NotFoundException('Vehicle not found');
    if (vehicle.customerId !== customer.id) {
      throw new BadRequestException('This vehicle does not belong to the selected customer');
    }
    if (dto.servicePackageId) await this.assertPackage(dto.servicePackageId);

    return this.prisma.$transaction(async (tx) => {
      await lockVehicle(tx, vehicle.id);
      await this.assertNoOpenBooking(tx, vehicle.id);
      await this.assertSlotAvailable(tx, when, settings.bookingSlotCapacity);

      const bookingNumber = await this.numbering.next('BK', tx);
      const booking = await tx.booking.create({
        data: {
          bookingNumber,
          customerId: customer.id,
          vehicleId: vehicle.id,
          scheduledAt: when,
          complaint: dto.complaint,
          servicePackageId: dto.servicePackageId,
          notes: dto.notes,
        },
        include: BOOKING_INCLUDE,
      });
      await this.activity.log(
        user,
        'create',
        'Booking',
        booking.id,
        `Booked ${vehicle.registrationNumber} for ${formatDateTime(when)} (${bookingNumber})`,
        tx,
      );
      return booking;
    });
  }

  async update(user: AuthUser, id: string, dto: UpdateBookingDto) {
    if (Object.values(dto).every((v) => v === undefined)) {
      throw new BadRequestException('Provide at least one field to update');
    }
    const settings = await this.settings.all();
    const when = dto.scheduledAt ? new Date(dto.scheduledAt) : null;
    if (when) {
      if (isInPast(when)) throw new BadRequestException('The booking time cannot be in the past');
      this.assertOpeningHours(when, settings);
    }
    if (dto.servicePackageId) await this.assertPackage(dto.servicePackageId);

    return this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, id);
      const existing = await tx.booking.findUniqueOrThrow({ where: { id } });
      if (!OPEN_BOOKING_STATUSES.includes(existing.status)) {
        throw new BadRequestException(`A ${BOOKING_LABELS[existing.status]} booking cannot be edited`);
      }

      if (dto.vehicleId && dto.vehicleId !== existing.vehicleId) {
        const vehicle = await tx.vehicle.findUnique({ where: { id: dto.vehicleId } });
        if (!vehicle) throw new NotFoundException('Vehicle not found');
        if (vehicle.customerId !== existing.customerId) {
          throw new BadRequestException("This vehicle does not belong to the booking's customer");
        }
        await lockVehicle(tx, vehicle.id);
        await this.assertNoOpenBooking(tx, vehicle.id, id);
      }
      if (when) await this.assertSlotAvailable(tx, when, settings.bookingSlotCapacity, id);

      const booking = await tx.booking.update({
        where: { id },
        data: {
          vehicleId: dto.vehicleId,
          scheduledAt: when ?? undefined,
          complaint: dto.complaint,
          servicePackageId: dto.servicePackageId,
          notes: dto.notes,
        },
        include: BOOKING_INCLUDE,
      });
      await this.activity.log(user, 'update', 'Booking', id, `Updated booking ${existing.bookingNumber}`, tx);
      return booking;
    });
  }

  async updateStatus(user: AuthUser, id: string, dto: BookingStatusDto) {
    const booking = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, id);
      const existing = await tx.booking.findUniqueOrThrow({ where: { id } });
      if (!canChangeBookingStatus(existing.status, dto.status)) {
        throw new BadRequestException(
          `A ${BOOKING_LABELS[existing.status]} booking cannot be marked ${BOOKING_LABELS[dto.status]}`,
        );
      }
      if (dto.status === 'NO_SHOW' && existing.scheduledAt.getTime() > Date.now()) {
        throw new BadRequestException('A booking can only be marked as a no-show after its scheduled time');
      }
      const notes = dto.note ? [existing.notes, `[${dto.status}] ${dto.note}`].filter(Boolean).join('\n') : undefined;
      const updated = await tx.booking.update({
        where: { id },
        data: { status: dto.status, notes },
        include: BOOKING_INCLUDE,
      });
      await this.activity.log(
        user,
        'status',
        'Booking',
        id,
        `Booking ${existing.bookingNumber} marked ${BOOKING_LABELS[dto.status]}`,
        tx,
      );
      return updated;
    });
    if (dto.status === 'CONFIRMED') await this.sendConfirmation(booking);
    return booking;
  }

  /** Converts the booking into a job card (status PENDING) and returns the job card. */
  async checkIn(user: AuthUser, id: string, dto: CheckInDto) {
    const existing = await this.prisma.booking.findUnique({
      where: { id },
      include: { vehicle: { include: { customer: { select: { name: true } } } } },
    });
    if (!existing) throw new NotFoundException('Booking not found');
    await this.orders.validateCheckIn(dto, existing.vehicle);

    const order = await this.prisma.$transaction(
      async (tx) => {
        await lockBooking(tx, id);
        const booking = await tx.booking.findUniqueOrThrow({ where: { id } });
        if (booking.status === 'CHECKED_IN') throw new ConflictException('This booking has already been checked in');
        if (!OPEN_BOOKING_STATUSES.includes(booking.status)) {
          throw new BadRequestException(`A ${BOOKING_LABELS[booking.status]} booking cannot be checked in`);
        }
        if (booking.vehicleId !== existing.vehicleId) {
          throw new ConflictException('The booking was changed while checking in; please try again');
        }

        const job = await this.orders.createJobCard(tx, user, {
          vehicle: existing.vehicle,
          complaint: booking.complaint,
          odometerReading: dto.odometerReading,
          fuelLevel: dto.fuelLevel,
          priority: dto.priority,
          promisedAt: dto.promisedAt,
          mechanicId: dto.mechanicId,
          note: `Checked in from booking ${booking.bookingNumber}`,
        });
        await tx.booking.update({ where: { id }, data: { status: 'CHECKED_IN', serviceOrderId: job.id } });
        await this.activity.log(
          user,
          'check_in',
          'Booking',
          id,
          `Checked in booking ${booking.bookingNumber} as ${job.orderNumber}`,
          tx,
        );
        return job;
      },
      { timeout: 15_000 },
    );
    await this.orders.flushNotifications(order.id);
    return this.orders.getOneOrder(order.id, user);
  }

  // ─────────────────────────────────────────────── helpers

  private assertOpeningHours(when: Date, settings: Settings) {
    if (!isWithinOpeningHours(when, settings.openingTime, settings.closingTime)) {
      throw new BadRequestException(
        `Bookings can only be scheduled between ${settings.openingTime} and ${settings.closingTime}`,
      );
    }
  }

  private async assertPackage(id: string) {
    const pkg = await this.prisma.servicePackage.findUnique({ where: { id } });
    if (!pkg) throw new NotFoundException('Service package not found');
    if (!pkg.isActive) throw new BadRequestException(`"${pkg.name}" is no longer offered`);
  }

  private async assertNoOpenBooking(tx: Prisma.TransactionClient, vehicleId: string, excludeId?: string) {
    const open = await tx.booking.findFirst({
      where: {
        vehicleId,
        status: { in: OPEN_BOOKING_STATUSES },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { bookingNumber: true, scheduledAt: true },
    });
    if (open) {
      throw new ConflictException(
        `This vehicle already has an open booking (${open.bookingNumber} on ${formatDateTime(open.scheduledAt)})`,
      );
    }
  }

  /** Capacity per clock hour; the advisory lock serialises concurrent bookings for the same slot. */
  private async assertSlotAvailable(
    tx: Prisma.TransactionClient,
    when: Date,
    capacity: number,
    excludeId?: string,
  ) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SLOT_LOCK_NAMESPACE}::int, ${slotKey(when)}::int)`;
    const { start, end } = slotWindow(when);
    const taken = await tx.booking.count({
      where: {
        scheduledAt: { gte: start, lt: end },
        status: { notIn: SLOT_FREE_STATUSES },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    });
    if (taken >= capacity) {
      const hh = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;
      throw new ConflictException(
        `The ${hh(start.getHours())}–${hh(start.getHours() + 1)} slot is fully booked (${taken} of ${capacity}). Please choose another time.`,
      );
    }
  }

  private async sendConfirmation(booking: BookingWithRelations) {
    try {
      const settings = await this.settings.all();
      await this.notifications.notify({
        customerId: booking.customerId,
        vehicleId: booking.vehicleId,
        type: 'BOOKING_CONFIRMED',
        subject: `Booking confirmed: ${booking.bookingNumber}`,
        message:
          `Hi ${booking.customer.name}, your booking ${booking.bookingNumber} for ${vehicleLabel(booking.vehicle)} ` +
          `is confirmed for ${formatDateTime(booking.scheduledAt)}` +
          (booking.servicePackage ? ` (${booking.servicePackage.name})` : '') +
          `. See you at ${settings.workshopName}!`,
      });
    } catch (e) {
      this.logger.warn(`Booking confirmation for ${booking.bookingNumber} not sent: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
