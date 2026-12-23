import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ServiceStatus } from '@prisma/client';
import { PaginationQueryDto, trim } from '../../common/pagination.js';

export const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** Fields captured when a vehicle is checked in (walk-in or from a booking). */
export class CheckInFieldsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(9_999_999)
  odometerReading?: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  fuelLevel?: string;

  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: Priority;

  @IsOptional()
  @IsDateString()
  promisedAt?: string;

  /** Optionally assign the technician straight away. */
  @IsOptional()
  @IsUUID()
  mechanicId?: string;
}

/** Walk-in check-in. */
export class createServiceOrderDto extends CheckInFieldsDto {
  @IsUUID()
  vehicleId: string;

  @Transform(trim)
  @IsString()
  @Length(3, 1000)
  complaint: string;
}

export class updateServiceOrderDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(3, 1000)
  complaint?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  diagnosis?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  workDescription?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(9_999_999)
  odometerReading?: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  fuelLevel?: string;

  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: Priority;

  @IsOptional()
  @IsDateString()
  promisedAt?: string;
}

export class updateServiceStatusDto {
  @IsEnum(ServiceStatus)
  status: ServiceStatus;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class assignMechanicDto {
  @IsUUID()
  mechanicId: string;
}

export class AddLabourDto {
  /** Defaults to the labour rate's name when labourRateId is given. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  description?: string;

  /** Hours (or quantity for flat-rate jobs). amount = hours × rate. Defaults to 1. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(999)
  hours?: number;

  /** Defaults to the labour rate's amount when labourRateId is given. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  rate?: number;

  @IsOptional()
  @IsUUID()
  labourRateId?: string;

  @IsOptional()
  @IsUUID()
  mechanicId?: string;
}

export class QualityCheckDto {
  @IsBoolean()
  passed: boolean;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class CancelOrderDto {
  @Transform(trim)
  @IsString()
  @Length(3, 300)
  reason: string;
}

const toStatusList = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null) return value;
  const parts = Array.isArray(value) ? value : [value];
  return parts
    .flatMap((v) => String(v).split(','))
    .map((s) => s.trim())
    .filter(Boolean);
};

export class ServiceOrderQueryDto extends PaginationQueryDto {
  /** One status or a comma-separated list: ?status=IN_PROGRESS,ON_HOLD */
  @IsOptional()
  @Transform(toStatusList)
  @IsEnum(ServiceStatus, { each: true })
  status?: ServiceStatus[];

  @IsOptional()
  @IsUUID()
  mechanicId?: string;

  @IsOptional()
  @IsUUID()
  vehicleId?: string;

  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: Priority;

  /** Created on/after (YYYY-MM-DD or ISO date-time). */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** Created on/before (YYYY-MM-DD is inclusive of the whole day). */
  @IsOptional()
  @IsDateString()
  to?: string;
}
