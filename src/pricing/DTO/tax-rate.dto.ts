import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsNumber, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { PaginationQueryDto, toBoolean, trim } from '../../common/pagination.js';

export class CreateTaxRateDto {
  @Transform(trim)
  @IsString()
  @Length(2, 40)
  name: string;

  /** Percentage, e.g. 18 for 18 % GST. */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  rate: number;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateTaxRateDto extends PartialType(CreateTaxRateDto) {}

export class TaxRateQueryDto extends PaginationQueryDto {
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isActive?: boolean;
}
