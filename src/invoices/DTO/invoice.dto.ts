import { Transform, Type } from 'class-transformer';
import { IsDateString, IsEnum, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { InvoiceStatus } from '@prisma/client';
import { PaginationQueryDto, trim } from '../../common/pagination.js';

/** Blank form fields mean "not provided". */
const blankToUndefined = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const v = value.trim();
  return v === '' ? undefined : v;
};
const optionalCode = ({ value }: { value: unknown }) => {
  const v = blankToUndefined({ value });
  return typeof v === 'string' ? v.toUpperCase() : v;
};

export class InvoicePricingDto {
  /** Apply a configured discount code (cannot be combined with `discount`). */
  @IsOptional()
  @Transform(optionalCode)
  @IsString()
  @MaxLength(20)
  discountCode?: string;

  /** Manual flat discount amount; 0 removes any discount. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99_999_999)
  discount?: number;

  /** Defaults to the active default tax rate (generate) or the current rate (update). */
  @IsOptional()
  @Transform(blankToUndefined)
  @IsUUID()
  taxRateId?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class GenerateInvoiceDto extends InvoicePricingDto {
  @IsUUID()
  serviceOrderId: string;
}

export class UpdateInvoiceDto extends InvoicePricingDto {}

export class CancelInvoiceDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class InvoiceQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(InvoiceStatus)
  status?: InvoiceStatus;

  /** Filters on the invoice creation date (inclusive; YYYY-MM-DD or ISO). */
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}
