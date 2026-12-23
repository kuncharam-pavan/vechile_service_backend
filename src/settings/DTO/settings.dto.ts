import { Transform, Type } from 'class-transformer';
import { IsEmail, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { trim } from '../../common/pagination.js';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);

/** Partial update of the workshop settings; omitted keys keep their current value. */
export class UpdateSettingsDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(120)
  workshopName?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(160)
  tagline?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  address?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^[+\d][\d\s()-]{5,24}$/, { message: 'phone must be a valid phone number' })
  phone?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(160)
  email?: string;

  @IsOptional()
  @Transform(upper)
  @IsString()
  @ValidateIf((_o, v) => v !== '')
  @Matches(GSTIN, { message: 'gstNumber must be a valid 15-character GSTIN' })
  gstNumber?: string;

  @IsOptional()
  @Transform(upper)
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be a 3-letter ISO code such as INR' })
  currency?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  invoiceDueDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  bookingSlotCapacity?: number;

  @IsOptional()
  @Matches(TIME, { message: 'openingTime must be HH:mm' })
  openingTime?: string;

  @IsOptional()
  @Matches(TIME, { message: 'closingTime must be HH:mm' })
  closingTime?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  reminderIntervalMonths?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(500)
  @Max(100_000)
  reminderIntervalKm?: number;
}
