import { Transform, Type } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsOptional, IsString, Length, Matches, MaxLength, ValidateNested } from 'class-validator';
import { PaginationQueryDto, trim } from '../../common/pagination.js';
import { VehicleFieldsDto } from '../../vechicles/DTO/vehicle.dto.js';

const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;
const digits = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/[\s-]/g, '') : value;

export class createDto {
  @Transform(trim)
  @IsString()
  @Length(2, 80)
  name: string;

  @Transform(lower)
  @IsEmail()
  email: string;

  @Transform(digits)
  @Matches(/^\+?[0-9]{10,13}$/, { message: 'phone must be 10-13 digits' })
  phone: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  address?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  /** Optionally register the customer's first vehicle in the same request. */
  @IsOptional()
  @ValidateNested()
  @Type(() => VehicleFieldsDto)
  vehicle?: VehicleFieldsDto;
}

export class updateDto {
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @Length(2, 80) name?: string;
  @IsOptional() @Transform(lower) @IsEmail() email?: string;
  @IsOptional() @Transform(digits) @Matches(/^\+?[0-9]{10,13}$/, { message: 'phone must be 10-13 digits' }) phone?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(200) address?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) city?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class CustomerQueryDto extends PaginationQueryDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  city?: string;
}
