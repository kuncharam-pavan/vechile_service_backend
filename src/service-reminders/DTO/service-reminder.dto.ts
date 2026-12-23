import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { ReminderStatus } from '@prisma/client';
import { PaginationQueryDto, toBoolean, trim } from '../../common/pagination.js';

// New reminders always start PENDING; they become SENT only through
// POST /service-reminders/:id/send, which actually notifies the customer.
export class createReminder {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reminderMessage: string;

  @IsOptional()
  @IsDateString()
  reminderDate?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(9_999_999)
  reminderMileage?: number;

  @IsUUID()
  vehicleId: string;

  @IsOptional()
  @IsUUID()
  relatedServiceOrderId?: string;
}

export class updateReminder {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reminderMessage?: string;

  @IsOptional()
  @IsDateString()
  reminderDate?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(9_999_999)
  reminderMileage?: number;

  /** PENDING, COMPLETED or CANCELLED (SENT is set by the send action). */
  @IsOptional()
  @IsEnum(ReminderStatus)
  reminderStatus?: ReminderStatus;

  @IsOptional()
  @IsUUID()
  vehicleId?: string;

  @IsOptional()
  @IsUUID()
  relatedServiceOrderId?: string;
}

// GET /service-reminders?vehicleId=..&reminderStatus=..&due=true
export class queryReminder extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  vehicleId?: string;

  @IsOptional()
  @IsEnum(ReminderStatus)
  reminderStatus?: ReminderStatus;

  /** Only reminders whose date is today or earlier. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  due?: boolean;
}
