import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { PaginationQueryDto, toBoolean, trim } from '../../common/pagination.js';

const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

// Indian GSTIN: 2-digit state code + PAN + entity number + 'Z' + checksum.
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export class CreateSupplierDto {
  @Transform(trim)
  @IsString()
  @Length(2, 100)
  name: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  contactPerson?: string;

  @IsOptional()
  @Transform(trim)
  @Matches(/^[0-9+\-\s]{7,15}$/, { message: 'phone must be a valid phone number' })
  phone?: string;

  @IsOptional()
  @Transform(lower)
  @IsEmail()
  @MaxLength(120)
  email?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(250)
  address?: string;

  @IsOptional()
  @Transform(upper)
  @Matches(GSTIN, { message: 'gstNumber must be a valid 15-character GSTIN' })
  gstNumber?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateSupplierDto extends PartialType(CreateSupplierDto) {}

export class SupplierQueryDto extends PaginationQueryDto {
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isActive?: boolean;
}
