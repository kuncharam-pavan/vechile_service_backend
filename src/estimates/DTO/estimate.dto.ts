import { PartialType } from '@nestjs/mapped-types';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApprovalChannel, EstimateStatus, LineItemType } from '@prisma/client';
import { PaginationQueryDto, trim } from '../../common/pagination.js';

export class EstimateItemDto {
  @IsEnum(LineItemType)
  type: LineItemType;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  description?: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(10_000)
  quantity: number;

  /** Defaults from the referenced part / labour rate / package when omitted. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  unitPrice?: number;

  @IsOptional()
  @IsUUID()
  partId?: string;

  @IsOptional()
  @IsUUID()
  labourRateId?: string;

  @IsOptional()
  @IsUUID()
  packageId?: string;
}

export class CreateEstimateDto {
  @IsUUID()
  serviceOrderId: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one line to the estimate' })
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => EstimateItemDto)
  items: EstimateItemDto[];

  /** Flat discount amount, applied before tax. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  discount?: number;

  @IsOptional()
  @IsUUID()
  taxRateId?: string;

  @IsOptional()
  @IsDateString()
  validUntil?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

class EstimateBodyDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one line to the estimate' })
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => EstimateItemDto)
  items: EstimateItemDto[];

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  discount: number;

  @IsUUID()
  taxRateId: string;

  @IsDateString()
  validUntil: string;

  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  notes: string;
}

/** Same body as create minus serviceOrderId; every field optional (DRAFT only). */
export class UpdateEstimateDto extends PartialType(EstimateBodyDto) {}

export class ApproveEstimateDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Record who approved the estimate' })
  @MaxLength(120)
  approvedByName: string;

  @IsEnum(ApprovalChannel)
  channel: ApprovalChannel;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class RejectEstimateDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  approvedByName?: string;

  @IsOptional()
  @IsEnum(ApprovalChannel)
  channel?: ApprovalChannel;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class EstimateQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(EstimateStatus)
  status?: EstimateStatus;

  @IsOptional()
  @IsUUID()
  serviceOrderId?: string;
}
