import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  NotEquals,
} from 'class-validator';
import { OmitType, PartialType } from '@nestjs/mapped-types';
import { PartMovementType } from '@prisma/client';
import { PaginationQueryDto, toBoolean, trim } from '../../common/pagination.js';

const upperCode = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

// 1. Create Part DTO
// NOTE: no property initializers here. UpdatePartDto inherits this class, and
// initializers would silently reset flags on every PATCH. Defaults
// (stock 0, minimum 5, available true) are applied by the Prisma schema.
export class CreatePartDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  partName: string;

  @Transform(upperCode)
  @IsString()
  @Matches(/^[A-Z0-9][A-Z0-9_./-]{1,39}$/, {
    message: 'partCode must be 2-40 characters: letters, digits, "-", "_", "/" or "."',
  })
  partCode: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  partDescription?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  category?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  brand?: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  partPrice: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  costPrice?: number;

  /** Opening stock; recorded as an ADJUSTMENT movement. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  availableStock?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  minimumStock?: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  location?: string;

  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;
}

// 2. Update Part DTO — stock only changes through adjust-stock, purchases and
// job usage, so every change lands in the stock movement ledger.
export class UpdatePartDto extends PartialType(OmitType(CreatePartDto, ['availableStock'] as const)) {}

// 3. Get Parts Query DTO
export class GetPartsQueryDto extends PaginationQueryDto {
  // ?lowStock=true -> only parts at or below their minimum stock
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  lowStock?: boolean;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  category?: string;

  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isAvailable?: boolean;
}

// 4. Manual stock adjustment (stock take, damage, write-off, found stock)
export class AdjustStockDto {
  @Type(() => Number)
  @IsInt()
  @NotEquals(0, { message: 'quantity must not be zero' })
  @Min(-1_000_000)
  @Max(1_000_000)
  quantity: number;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  note: string;
}

// 5. Stock movement ledger query
export class MovementQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  partId?: string;

  @IsOptional()
  @IsEnum(PartMovementType)
  type?: PartMovementType;
}
