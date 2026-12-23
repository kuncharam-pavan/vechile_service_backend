import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';
import { UserRole } from '@prisma/client';
import { PaginationQueryDto, toBoolean, trim } from '../../common/pagination.js';
import { PASSWORD_MESSAGE, PASSWORD_RULE } from '../../auth/DTO/auth.dto.js';

const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class CreateUserDto {
  @Transform(trim)
  @IsString()
  @Length(2, 80)
  name: string;

  @Transform(lower)
  @IsEmail()
  email: string;

  @IsOptional()
  @Transform(trim)
  @Matches(/^[0-9+\-\s]{7,15}$/, { message: 'phone must be a valid phone number' })
  phone?: string;

  @IsEnum(UserRole)
  role: UserRole;

  @IsString()
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  password: string;
}

export class UpdateDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @Length(2, 80)
  name?: string;

  @IsOptional()
  @Transform(lower)
  @IsEmail()
  email?: string;

  @IsOptional()
  @Transform(trim)
  @Matches(/^[0-9+\-\s]{7,15}$/, { message: 'phone must be a valid phone number' })
  phone?: string;

  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/** Role change for an approved account; the reason is kept in the activity log. */
export class ChangeRoleDto {
  @IsEnum(UserRole)
  role: UserRole;

  @Transform(trim)
  @IsString()
  @Length(10, 300, { message: 'reason must be 10–300 characters explaining why the role is changing' })
  reason: string;
}

export class ResetPasswordDto {
  @IsString()
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  password: string;
}

export class UserQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isActive?: boolean;
}
