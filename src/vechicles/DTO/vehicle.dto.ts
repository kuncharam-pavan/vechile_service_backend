import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { VehicleType } from '@prisma/client';
import { PaginationQueryDto, trim } from '../../common/pagination.js';

// Registration numbers are stored upper-case without spaces (TS09EA1234).
const normaliseReg = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/[\s-]/g, '').toUpperCase() : value;
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;
const currentYear = new Date().getFullYear();

/**
 * Optional, but unlike @IsOptional() a `null` is still validated (and so rejected):
 * for columns that are required in the database and therefore cannot be cleared.
 */
const OptionalNotNull = () => ValidateIf((_dto: object, value: unknown) => value !== undefined);

export class VehicleFieldsDto {
  @Transform(normaliseReg)
  @IsString()
  @Matches(/^[A-Z0-9]{4,12}$/, { message: 'registrationNumber must be 4-12 letters/digits' })
  registrationNumber: string;

  @IsOptional()
  @IsEnum(VehicleType)
  type?: VehicleType;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  brand: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  model: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(50)
  variant?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1950)
  @Max(currentYear + 1)
  manufacturingYear?: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(30)
  color?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  fuelType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  transmission?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(9_999_999)
  currentMileage?: number;

  @IsOptional()
  @Transform(upper)
  @Matches(/^[A-HJ-NPR-Z0-9]{17}$/, { message: 'vin must be 17 characters (no I, O or Q)' })
  vin?: string;

  @IsOptional()
  @Transform(upper)
  @IsString()
  @MaxLength(30)
  engineNumber?: string;

  @IsOptional()
  @IsDateString()
  registrationDate?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  insuranceProvider?: string;

  @IsOptional()
  @IsDateString()
  insuranceExpiry?: string;
}

export class CreateVehicleDto extends VehicleFieldsDto {
  @IsUUID()
  customerId: string;
}

/**
 * Partial update. An omitted field is left unchanged; `null` clears an optional
 * field. Required fields (registrationNumber, type, brand, model, customerId)
 * reject `null`. An empty string is stored as sent (send `null` to clear).
 */
export class UpdateVehicleDto {
  @OptionalNotNull() @Transform(normaliseReg) @Matches(/^[A-Z0-9]{4,12}$/, { message: 'registrationNumber must be 4-12 letters/digits' })
  registrationNumber?: string;
  @OptionalNotNull() @IsEnum(VehicleType) type?: VehicleType;
  @OptionalNotNull() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(50) brand?: string;
  @OptionalNotNull() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(50) model?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(50) variant?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1950) @Max(currentYear + 1) manufacturingYear?: number | null;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30) color?: string | null;
  @IsOptional() @IsString() @MaxLength(20) fuelType?: string | null;
  @IsOptional() @IsString() @MaxLength(20) transmission?: string | null;
  /** May not go below the recorded mileage; `null` is only accepted while none is recorded. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(9_999_999) currentMileage?: number | null;
  @IsOptional() @Transform(upper) @Matches(/^[A-HJ-NPR-Z0-9]{17}$/, { message: 'vin must be 17 characters (no I, O or Q)' }) vin?: string | null;
  @IsOptional() @Transform(upper) @IsString() @MaxLength(30) engineNumber?: string | null;
  @IsOptional() @IsDateString() registrationDate?: string | null;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) insuranceProvider?: string | null;
  @IsOptional() @IsDateString() insuranceExpiry?: string | null;
  @OptionalNotNull() @IsUUID() customerId?: string;
}

export class VehicleQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(VehicleType)
  type?: VehicleType;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  /** Case-insensitive exact match on the stored fuel type ("petrol" finds "Petrol"); blank means any. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(30)
  fuelType?: string;
}
