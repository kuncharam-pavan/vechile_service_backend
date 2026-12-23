import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { InspectionCondition } from '@prisma/client';
import { PaginationQueryDto, trim } from '../../common/pagination.js';

export class ChecklistItemDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  item: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  area: string;

  @IsEnum(InspectionCondition)
  condition: InspectionCondition;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  notes?: string;
}

/** PUT semantics: the whole inspection sheet is replaced on every save. */
export class UpsertInspectionDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Record at least one checklist item' })
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ChecklistItemDto)
  checklist: ChecklistItemDto[];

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
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  exteriorNotes?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  interiorNotes?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  recommendations?: string;

  @IsEnum(InspectionCondition)
  overallCondition: InspectionCondition;
}

export class InspectionQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(InspectionCondition)
  condition?: InspectionCondition;
}
