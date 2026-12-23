import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEmail, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { PaginationQueryDto, toBoolean, trim } from '../../common/pagination.js';

export class createMechDto {
  @Transform(trim)
  @IsString()
  @Length(2, 80)
  name: string;

  @Matches(/^[0-9]{10}$/, { message: 'phone must be 10 digits' })
  phone: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  specialization?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  skillLevel?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  hourlyRate?: number;

  @IsOptional()
  @IsDateString()
  joinedAt?: string;

  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  /** Link to a MECHANIC user account so they can log in and see their jobs. */
  @IsOptional()
  @IsUUID()
  userId?: string;
}

export class updateMechDto extends PartialType(createMechDto) {}

export class MechanicQueryDto extends PaginationQueryDto {
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isAvailable?: boolean;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isActive?: boolean;
}
