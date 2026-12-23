import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { LabourRateType } from '@prisma/client';
import { PaginationQueryDto, toBoolean, trim } from '../../common/pagination.js';

const upperCode = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;
const trimList = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? value.map((v) => (typeof v === 'string' ? v.trim() : v)).filter((v) => v !== '')
    : value;

const CODE_RULE = /^[A-Z0-9][A-Z0-9_-]{1,29}$/;
const CODE_MESSAGE = 'code must be 2-30 characters: letters, digits, "-" or "_"';

// ─────────────────────────────────────────────── service categories

export class CreateServiceCategoryDto {
  @Transform(trim)
  @IsString()
  @Length(2, 60)
  name: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  description?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateServiceCategoryDto extends PartialType(CreateServiceCategoryDto) {}

export class CatalogQueryDto extends PaginationQueryDto {
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isActive?: boolean;
}

// ─────────────────────────────────────────────── service packages

export class CreateServicePackageDto {
  @Transform(upperCode)
  @IsString()
  @Matches(CODE_RULE, { message: CODE_MESSAGE })
  code: string;

  @Transform(trim)
  @IsString()
  @Length(2, 80)
  name: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @Transform(trimList)
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  inclusions?: string[];

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  labourCharge: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(7200)
  estimatedMinutes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(200_000)
  recommendedEveryKm?: number;

  @IsUUID()
  categoryId: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateServicePackageDto extends PartialType(CreateServicePackageDto) {}

export class ServicePackageQueryDto extends CatalogQueryDto {
  @IsOptional()
  @IsUUID()
  categoryId?: string;
}

// ─────────────────────────────────────────────── labour rates

export class CreateLabourRateDto {
  @Transform(upperCode)
  @IsString()
  @Matches(CODE_RULE, { message: CODE_MESSAGE })
  code: string;

  @Transform(trim)
  @IsString()
  @Length(2, 80)
  name: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  description?: string;

  @IsOptional()
  @IsEnum(LabourRateType)
  rateType?: LabourRateType;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  amount: number;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateLabourRateDto extends PartialType(CreateLabourRateDto) {}

export class LabourRateQueryDto extends CatalogQueryDto {
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsEnum(LabourRateType)
  rateType?: LabourRateType;
}
