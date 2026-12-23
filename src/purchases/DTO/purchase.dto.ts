import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { OmitType, PartialType } from '@nestjs/mapped-types';
import { PurchaseStatus } from '@prisma/client';
import { PaginationQueryDto, trim } from '../../common/pagination.js';

export class PurchaseItemDto {
  @IsUUID()
  partId: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  quantity: number;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  unitCost: number;
}

export class CreatePurchaseDto {
  @IsUUID()
  supplierId: string;

  @IsOptional()
  @IsDateString()
  expectedAt?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  notes?: string;

  // A draft may start empty; it needs at least one item before it is ordered.
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PurchaseItemDto)
  items: PurchaseItemDto[];
}

/**
 * Drafts only. When `items` is sent it replaces the whole item list. Omitted
 * fields stay unchanged; `expectedAt: null` / `notes: null` clear them.
 */
export class UpdatePurchaseDto extends PartialType(OmitType(CreatePurchaseDto, ['expectedAt', 'notes'] as const)) {
  @IsOptional()
  @IsDateString()
  expectedAt?: string | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

export class PurchaseQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(PurchaseStatus)
  status?: PurchaseStatus;

  @IsOptional()
  @IsUUID()
  supplierId?: string;
}
