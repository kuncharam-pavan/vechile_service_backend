import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { DiscountType } from '@prisma/client';
import { PartialType } from '@nestjs/mapped-types';
import { PaginationQueryDto, toBoolean, trim } from '../../common/pagination.js';

export const normaliseCode = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

const MAX_MONEY = 99_999_999;

export class CreateDiscountDto {
  @Transform(normaliseCode)
  @Matches(/^[A-Z0-9_-]{3,20}$/, { message: 'code must be 3-20 letters, digits, "-" or "_"' })
  code: string;

  @Transform(trim)
  @IsString()
  @Length(2, 80)
  name: string;

  @IsEnum(DiscountType)
  type: DiscountType;

  /** Percentage (≤ 100) for PERCENT, currency amount for FLAT. */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_MONEY)
  value: number;

  /** Cap for PERCENT discounts; null clears it. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_MONEY)
  maxDiscount?: number | null;

  @IsOptional()
  @IsDateString()
  validFrom?: string | null;

  @IsOptional()
  @IsDateString()
  validTo?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  usageLimit?: number | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateDiscountDto extends PartialType(CreateDiscountDto) {}

export class DiscountQueryDto extends PaginationQueryDto {
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsEnum(DiscountType)
  type?: DiscountType;
}

export class ValidateDiscountQueryDto {
  @Transform(normaliseCode)
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  code: string;

  /** Bill amount the discount would apply to. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_MONEY)
  amount?: number;
}
