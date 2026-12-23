import { Transform } from 'class-transformer';
import { IsDateString, IsEnum, IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { BookingStatus } from '@prisma/client';
import { PaginationQueryDto, trim } from '../../common/pagination.js';
import { CheckInFieldsDto } from '../../service-orders/DTO/service-order.dto.js';

export class CreateBookingDto {
  @IsUUID()
  customerId: string;

  @IsUUID()
  vehicleId: string;

  @IsDateString()
  scheduledAt: string;

  @Transform(trim)
  @IsString()
  @Length(3, 1000)
  complaint: string;

  @IsOptional()
  @IsUUID()
  servicePackageId?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

/** Editable while PENDING/CONFIRMED. `null` clears servicePackageId / notes. */
export class UpdateBookingDto {
  @IsOptional()
  @IsUUID()
  vehicleId?: string;

  @IsOptional()
  @IsDateString()
  scheduledAt?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(3, 1000)
  complaint?: string;

  @IsOptional()
  @IsUUID()
  servicePackageId?: string | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export const MANUAL_BOOKING_STATUSES = ['CONFIRMED', 'CANCELLED', 'NO_SHOW'] as const;

export class BookingStatusDto {
  @IsIn(MANUAL_BOOKING_STATUSES)
  status: (typeof MANUAL_BOOKING_STATUSES)[number];

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  note?: string;
}

/** Check-in creates the job card: odometer, fuel level, promised time, priority, optional technician. */
export class CheckInDto extends CheckInFieldsDto {}

export class BookingQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(BookingStatus)
  status?: BookingStatus;

  /** scheduledAt on/after (YYYY-MM-DD or ISO date-time). */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** scheduledAt on/before (YYYY-MM-DD includes the whole day). */
  @IsOptional()
  @IsDateString()
  to?: string;

  /** A single day (YYYY-MM-DD); overrides from/to. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' })
  date?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  vehicleId?: string;
}
