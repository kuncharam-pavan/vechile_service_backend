import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { OmitType } from '@nestjs/mapped-types';
import { PaymentMethod, PaymentStatus } from '@prisma/client';
import { PaginationQueryDto, trim } from '../../common/pagination.js';

const blankToUndefined = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const v = value.trim();
  return v === '' ? undefined : v;
};

const MAX_MONEY = 99_999_999;

export class CreatePaymentDto {
  @IsUUID()
  invoiceId: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_MONEY)
  amount: number;

  @IsEnum(PaymentMethod)
  method: PaymentMethod;

  /** Gateway / UPI / bank reference; must be unique when given. */
  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  @MaxLength(100)
  transactionId?: string;

  /**
   * Generated once per payment form submission (crypto.randomUUID()). Retrying the
   * same submission returns the payment already recorded instead of a duplicate.
   */
  @IsUUID()
  idempotencyKey: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class RefundDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_MONEY)
  amount: number;

  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason: string;
}

export class PaymentQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(PaymentMethod)
  method?: PaymentMethod;

  @IsOptional()
  @IsEnum(PaymentStatus)
  status?: PaymentStatus;

  /** Filters on the payment date (inclusive; YYYY-MM-DD or ISO). */
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsUUID()
  invoiceId?: string;
}

export class RefundQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsUUID()
  paymentId?: string;
}

const PAGING = ['page', 'limit', 'sortOrder'] as const;

/** GET /payments/summary: the list filters without paging (totals cover every match). */
export class PaymentSummaryQueryDto extends OmitType(PaymentQueryDto, PAGING) {}

/** GET /payments/refunds/summary: the refund list filters without paging. */
export class RefundSummaryQueryDto extends OmitType(RefundQueryDto, PAGING) {}
